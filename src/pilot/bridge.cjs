// Private transport for the controller. The session exposes only the controller's five verbs.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const {
  RuntimeClient
} = require('/Applications/Orca.app/Contents/Resources/app.asar.unpacked/out/cli/runtime/client.js')
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex')
const tag = (x) => sha(JSON.stringify(x)).slice(0, 16)
async function connect(home, host, initial = false) {
  assert(['win-native', 'win-wsl'].includes(host))
  const cfg = JSON.parse(fs.readFileSync(path.join(home, 'routes.json')))[host]
  const { worktree, root, python } = cfg,
    win = host === 'win-native'
  const join = win ? path.win32.join : path.posix.join
  const client = new RuntimeClient(undefined, 10000, null, host)
  assert(client.isRemote)
  const rpc = async (method, params, timeoutMs = 10000) =>
    (await client.call(method, params, { timeoutMs })).result
  const r = await rpc('status.get', {})
  assert(
    r.appVersion === cfg.version &&
      r.hostPlatform === cfg.platform &&
      tag(r.runtimeId) === cfg.runtime &&
      tag(r.machineName) === cfg.machine
  )
  const peer = tag(r.pairedDeviceId || [cfg.repoId, cfg.runtime])
  if (!initial) {
    assert.equal(peer, cfg.peer)
  }
  async function grant(name) {
    assert(/^[a-z0-9_-]+\.(json|txt|py|mp4|zip)$/.test(name))
    const absolutePath = join(root, name)
    const q = await rpc('files.resolveTerminalPath', { worktree, pathText: absolutePath })
    if (!q.exists) {
      throw new Error(`missing ${name}`)
    }
    assert(q.openTarget?.kind === 'absolute-file' && q.openTarget.absolutePath === absolutePath)
    return {
      size: q.openTarget.byteLength,
      params: { absolutePath, worktree, grantId: q.openTarget.grantId }
    }
  }
  async function read(name) {
    const { params: g, size } = await grant(name)
    assert(Number.isSafeInteger(size) && size <= 8388608)
    let offset = 0,
      buf = []
    for (;;) {
      const r = await rpc('files.readTerminalArtifactChunk', { ...g, offset, length: 262144 })
      const b = Buffer.from(r.contentBase64, 'base64')
      assert(b.length === r.bytesRead && offset + b.length <= size)
      buf.push(b)
      offset += b.length
      if (r.eof) {
        assert.equal(offset, size)
        return Buffer.concat(buf)
      }
      assert(b.length)
    }
  }
  async function put(name, content) {
    assert((await read(name)).length === 0)
    await rpc('files.writeTerminalArtifact', { ...(await grant(name)).params, content })
    assert((await read(name)).equals(Buffer.from(content)))
  }
  async function start(args, limit = 16000, detach = false) {
    const quote = (s) => `'${s.replaceAll("'", win ? "''" : "'\\''")}'`
    const command =
      (win ? '& ' : '') +
      [python, '-I', '-B', '-X', 'utf8', ...args].map(quote).join(' ') +
      (win ? '; exit $LASTEXITCODE' : '; exit $?')
    const mark = performance.now()
    const { terminal } = await rpc('terminal.create', {
      worktree,
      title: 'Orca R2',
      ...(win ? { shell: 'powershell.exe' } : {}),
      command,
      focus: false,
      presentation: 'background',
      startupCommandDelivery: 'shell-ready',
      clientMutationId: crypto.randomUUID()
    })
    assert(terminal.handle)
    if (detach) {
      return { pending: true }
    }
    const waited = performance.now()
    const { wait } = await rpc(
      'terminal.wait',
      { terminal: terminal.handle, for: 'exit', timeoutMs: limit },
      limit + 5000
    )
    if (!wait.satisfied || wait.exitCode !== 0) {
      throw new Error(`terminal ${wait.status} exit ${wait.exitCode}`)
    }
    return {
      exit: wait.exitCode,
      createMs: Math.round(waited - mark),
      waitMs: Math.round(performance.now() - waited)
    }
  }
  return { rpc, peer, start, read, put, grant, root, join, win }
}
module.exports = { connect, sha }
