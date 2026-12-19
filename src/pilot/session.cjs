const fs = require('node:fs'),
  path = require('node:path'),
  readline = require('node:readline'),
  assert = require('node:assert/strict')
const { execNativeFileSync: execFileSync } = require('./process.cjs')
const { controller } = require('./controller.cjs')
const home = process.env.ORCA_R2_HOME
process.umask(0o077)
const c = controller(home)
const key = { type: 'string', pattern: '^[a-f0-9]{32}$' }
const defs = [
  [
    'plan',
    '预览样例任务，preview 调暗样例天空、编译、测试，测试通过后导出含 AAC 音轨的五秒预览。linux 仅测可移植样例。native 规划 MSVC 编译和六项图形测试。device 只预览本机设备。',
    { intent: { type: 'string', enum: ['preview', 'linux', 'native', 'device'] } }
  ],
  [
    'submit',
    '按预览的 id 和 digest 提交一次，返回分步状态。',
    { id: key, digest: { type: 'string', pattern: '^[a-f0-9]{64}$' } }
  ],
  ['status', '凭计划编号查看原任务，不续派。', { id: key }],
  ['collect', '在 Mac 核对并收件。只取已有结果。', { id: key }],
  ['cancel', '请求取消本次任务，等待整树退出证明。', { id: key }]
]
const tools = defs
  .filter(([name]) => !process.env.ORCA_R2_READ_ONLY || name === 'status')
  .filter(([name]) => process.env.ORCA_R2_ONCE !== '1' || name !== 'cancel')
  .map(([name, description, properties]) => ({
    name,
    description,
    inputSchema: {
      type: 'object',
      properties,
      required: Object.keys(properties),
      additionalProperties: false
    }
  }))
function view(id) {
  const s = c.status(id)
  return {
    id,
    snapshot: s.snapshot,
    stale: s.stale,
    versionStatus: s.stale ? '旧快照，当前编辑未测试' : '与当前保存的样例一致',
    steps: s.steps.map((j) => ({
      request: j.request,
      host: j.host,
      state: j.state,
      cancel: j.cancel,
      tests: j.result?.steps?.reduce(
        (n, q) => n + (['check', 'test'].includes(q.op) ? q.tests : 0),
        0
      ),
      hash: j.result?.output?.hash,
      bytes: j.result?.output?.size
    }))
  }
}
function mediaInfo(file) {
  if (!file) {
    return undefined
  }
  const info = { bytes: fs.statSync(file).size, sha256Verified: true }
  try {
    const ffprobe = ['/opt/homebrew/bin/ffprobe', '/usr/local/bin/ffprobe'].find((p) =>
      fs.existsSync(p)
    )
    if (!ffprobe) {
      return info
    }
    const source = JSON.parse(
      execFileSync(
        ffprobe,
        [
          '-v',
          'error',
          '-protocol_whitelist',
          'file',
          '-show_entries',
          'stream=codec_type,codec_name,duration,nb_frames',
          '-of',
          'json',
          file
        ],
        { timeout: 3800, maxBuffer: 8192, encoding: 'utf8' }
      )
    )
    return { ...info, streams: source.streams }
  } catch {
    return { ...info, metadata: '需实测' }
  }
}
const goals = new Set()
async function call(name, args) {
  const tool = tools.find((x) => x.name === name)
  assert(tool)
  assert.deepEqual(Object.keys(args).sort(), [...tool.inputSchema.required].sort())
  for (const [k, v] of Object.entries(args)) {
    const def = tool.inputSchema.properties[k]
    assert(
      typeof v === 'string' && (def.enum ? def.enum.includes(v) : new RegExp(def.pattern).test(v))
    )
  }
  const { id, digest, intent } = args
  if (name === 'plan') {
    if (process.env.ORCA_R2_ONCE === '1') {
      assert(!goals.size)
    }
    const p = c.plan(intent)
    if (p.id) {
      goals.add(p.id)
    }
    return p
  }
  if (name === 'submit') {
    assert(goals.has(id))
    const fresh = c.enqueue(id, digest)
    const stateBefore = view(id)
    const calls = fresh
      ? (await c.pump()).filter(
          (x) => x.phase === 'held' || stateBefore.steps.some((s) => s.request === x.request)
        )
      : []
    if (fresh && process.env.ORCA_R2_ONCE === '1') {
      const { userCPUTime, systemCPUTime, maxRSS } = process.resourceUsage()
      fs.writeFileSync(
        path.join(home, `metrics-${id}.json`),
        JSON.stringify({ userCPUTime, systemCPUTime, maxRSS }),
        { flag: 'wx', mode: 0o600, flush: true }
      )
    }
    return {
      ...view(id),
      reason: calls.find((x) => x.phase === 'held')?.reason,
      received: calls.some((x) => x.downloaded !== undefined)
        ? 'Mac 已自动收件并核验 SHA-256。重复收件只补传缺失或受损分块。'
        : null,
      calls: calls.map(
        ({
          phase,
          connectMs,
          roundtripMs,
          receiveMs,
          uploadVerifiedMs,
          dispatchMs,
          executionMs,
          auditMs
        }) => ({
          uploadVerifiedMs,
          dispatchMs,
          executionMs,
          auditMs,
          phase,
          connectMs,
          roundtripMs,
          receiveMs
        })
      )
    }
  }
  if (name === 'collect') {
    const r = await c.collect(id)
    return {
      ...view(id),
      received: r.reports.map((x) => ({
        request: x.request,
        file: x.file ? 'dusk.mp4' : 'receipt.json',
        downloadedBlocksThisCall: x.blocks.length,
        media: mediaInfo(x.file)
      }))
    }
  }
  if (name === 'cancel') {
    assert(goals.has(id))
    await c.reconcile(id, true)
  }
  return view(id)
}
async function serve(m) {
  if (m.method === 'initialize') {
    return {
      protocolVersion: m.params.protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: 'orca-pilot', version: '2.0.0' }
    }
  }
  if (m.method === 'tools/list') {
    return { tools }
  }
  if (m.method === 'ping') {
    return {}
  }
  if (m.method !== 'tools/call') {
    throw new Error('unsupported')
  }
  const data = await call(m.params.name, m.params.arguments)
  return { content: [{ type: 'text', text: JSON.stringify(data) }] }
}
async function main() {
  const lines = readline.createInterface({ input: process.stdin })
  for await (const line of lines) {
    let m
    try {
      if (line.length > 8192) {
        throw new Error('oversize')
      }
      m = JSON.parse(line)
      if (m.id === undefined) {
        continue
      }
      const r = await serve(m)
      console.log(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: r }))
    } catch {
      console.log(
        JSON.stringify({
          jsonrpc: '2.0',
          id: m?.id ?? null,
          error: { code: -32602, message: '请求未确认。请按原编号查状态，勿再次提交。' }
        })
      )
    }
  }
}
main().then(() => process.exit(0))
