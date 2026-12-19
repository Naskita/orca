const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const { spawnNativeProcess: spawn } = require('./process.cjs')
const { randomUUID } = require('node:crypto')
const { sha } = require('./policy.cjs')
const { homedir, userInfo } = require('node:os')
const cli = '/opt/homebrew/bin/claude'
const node = '/opt/homebrew/bin/node'
function invoke(args, input, env, cwd, timeout) {
  return new Promise((resolve, reject) => {
    let data = '',
      size = 0
    const child = spawn(cli, args, {
      env,
      cwd,
      stdio: ['pipe', 'pipe', 'ignore'],
      timeout,
      windowsHide: true
    })
    child.once('error', reject)
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (s) => {
      size += Buffer.byteLength(s)
      if (size > 1024 * 1024) {
        child.kill()
      } else {
        data += s
      }
    })
    child.once('close', (code) => {
      if (size > 1024 * 1024) {
        reject(new Error('oversize'))
      } else {
        resolve({ code, data })
      }
    })
    child.stdin.once('error', reject)
    child.stdin.end(input)
  })
}
function requestText(input) {
  assert(typeof input === 'string' && input.length > 0 && input.length <= 96)
  const text = input.trim()
  const words =
    /^(?:[，。,.！!、？? ]|请|帮我|把|将|给我|看|一|点|下|再|调|暗|变|场景|样例|的|天空|降低|亮度|预览|五|5|秒|跑|执行|做|运行|测试|都|通过|过了|后|成功|就|并|检查|只|仅|构建|编译|渲染|生成|导出|短片|视频|带|含|声音|音轨|音乐|音频|合成|输出|段|新|当前|项目|然后|先|完成|可移植|验证|Linux|linux|Dusk|DUSK)+$/u
  if (!words.test(text) || !/(预览|测试|构建|编译|渲染|导出)/.test(text)) {
    throw new Error('outside')
  }
  return text
}
async function ask(home, input) {
  const prompt = requestText(input)
  const env = {
    HOME: homedir(),
    USER: userInfo().username,
    PATH: '/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin',
    LANG: 'en_US.UTF-8',
    ORCA_BACKGROUND_LAUNCH: '1',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    DISABLE_AUTOUPDATER: '1',
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
    CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1',
    ENABLE_TOOL_SEARCH: 'false'
  }
  const dir = fs.mkdtempSync(path.join(home, 'session-'))
  const status = await invoke(['auth', 'status', '--json'], '', env, dir, 10000)
  const a = JSON.parse(status.data)
  if (
    status.code !== 0 ||
    !a.loggedIn ||
    a.authMethod !== 'claude.ai' ||
    a.apiProvider !== 'firstParty' ||
    a.subscriptionType !== 'pro' ||
    JSON.parse(fs.readFileSync(path.join(homedir(), '.claude.json'))).oauthAccount
      ?.hasExtraUsageEnabled !== false
  ) {
    throw new Error('subscription')
  }
  const id = randomUUID()
  const entry = path.join(__dirname.replace('/app.asar/', '/app.asar.unpacked/'), 'session.cjs')
  const config = {
    mcpServers: {
      orca: {
        command: node,
        args: [entry],
        env: { ORCA_R2_HOME: home, ORCA_BACKGROUND_LAUNCH: '1', ORCA_R2: '1', ORCA_R2_ONCE: '1' }
      }
    }
  }
  const policy =
    '只处理合成样例。只可用 orca 的工具。先 plan 一次，按原 id 和 digest 提交一次。成功后 collect 同一 id。失败或待核对时不能再提交。简体中文简述计划编号、执行位置、测试数量和收件媒体流。'
  const args = [
    '-p',
    '--no-session-persistence',
    '--setting-sources',
    '',
    '--disable-slash-commands',
    '--strict-mcp-config',
    '--mcp-config',
    JSON.stringify(config),
    '--system-prompt',
    policy,
    '--session-id',
    id,
    '--permission-prompts',
    'none',
    '--tools',
    '',
    '--allowedTools',
    'mcp__orca__plan',
    'mcp__orca__submit',
    'mcp__orca__status',
    'mcp__orca__collect',
    '--output-format',
    'stream-json',
    '--verbose',
    '--max-budget-usd',
    '1.5'
  ]
  const started = Date.now()
  let code = null,
    turns = null,
    equivalent = null,
    answer = '',
    success = false
  const session = sha(id).slice(0, 16)
  const events = []
  try {
    const response = await invoke(args, prompt, env, dir, 165000)
    code = response.code
    for (const line of response.data.trim().split('\n')) {
      if (!line) {
        continue
      }
      const e = JSON.parse(line)
      if (e.type === 'result') {
        turns = e.num_turns
        equivalent = e.total_cost_usd
        success = !e.is_error
        answer = String(e.result || '')
          .replace(/(?:\/Users\/|\/home\/|[a-z]:[\\/])[^\s"]+/gi, '[local]')
          .slice(0, 1400)
      }
      if (e.type === 'assistant' || e.type === 'user') {
        for (const block of e.message?.content ?? []) {
          if (
            block.type === 'tool_use' &&
            /^mcp__orca__(plan|submit|status|collect)$/.test(block.name)
          ) {
            events.push([block.name, block.input])
          }
          if (block.type === 'tool_result') {
            const raw = Array.isArray(block.content) ? block.content[0]?.text : block.content
            if (typeof raw === 'string' && raw.startsWith('{')) {
              events.push(['result', JSON.parse(raw)])
            }
          }
        }
      }
    }
  } finally {
    const usage = {
      session,
      utc: new Date(started).toISOString(),
      exit: code,
      seconds: (Date.now() - started) / 1000,
      turns,
      costEquivalent: equivalent,
      billing: 'Pro, extra usage disabled'
    }
    fs.writeFileSync(path.join(dir, 'usage.jsonl'), `${JSON.stringify(usage)}\n`, {
      flag: 'wx',
      mode: 0o600,
      flush: true
    })
    fs.writeFileSync(
      path.join(dir, 'dialog.json'),
      JSON.stringify({ ...usage, input: prompt, answer, events, success }),
      { flag: 'wx', mode: 0o600, flush: true }
    )
  }
  if (code !== 0 || !success || !events.some((e) => e[0] === 'mcp__orca__submit')) {
    throw new Error('unconfirmed')
  }
  return answer
}
module.exports = { ask, requestText }
