// Incremental package build over the frozen, unchanged desktop outputs.
const fs = require('node:fs'),
  assert = require('node:assert/strict'),
  crypto = require('node:crypto'),
  path = require('node:path')
const bases = [
  'ee57b353e114af419dc6eabb415c58b318a92b4c',
  'c4e1840408629e34bf120cae82ced689a6397350'
]
const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
const stamp = process.env.ORCA_LOCAL_BUILD_VERSION,
  commit = process.env.ORCA_BUILD_COMMIT
assert(/^[0-9a-f]{40}$/.test(commit) && stamp.endsWith(commit.slice(0, 12)))
const locks = {
  'pnpm-lock.yaml': '8e3eebfde9f08037e77a87f4fbaa3d93492fc512fc6089990d868e26998fe404',
  'mobile/pnpm-lock.yaml': '2f013c2ebcee36c9454c325fe250a0e72c7735ef1cb1e9864273df5a374b425b'
}
for (const [file, value] of Object.entries(locks)) {
  assert.equal(sha(file), value)
}
const pkg = JSON.parse(fs.readFileSync('out/package.json'))
const base = pkg.commit
assert(bases.includes(base))
assert.equal(require('../../node_modules/electron/package.json').version, '45.6.1')
const dir = 'out/pilot'
fs.mkdirSync(dir)
const files = {}
for (const name of [
  'ask.cjs',
  'preload.cjs',
  'settings.cjs',
  'bridge.cjs',
  'controller.cjs',
  'session.cjs',
  'policy.cjs',
  'scope.py',
  'worker.py',
  'dusk.hlsl',
  'linux.cpp',
  'scene.cpp',
  'build.cmd',
  'entry.cjs',
  'tasks.cjs'
]) {
  const dest = path.join(dir, name)
  fs.copyFileSync(path.join(__dirname, name), dest, fs.constants.COPYFILE_EXCL)
  files[name] = sha(dest)
}
const panel = path.join(dir, 'panel.js')
async function finish() {
  const adapter = path.join(dir, 'process.cjs')
  const { outputFiles } = require('esbuild').buildSync({
    entryPoints: [path.join(__dirname, 'process.cjs')],
    bundle: true,
    write: false,
    platform: 'node',
    format: 'cjs',
    target: 'node24',
    conditions: ['orca-source'],
    minify: true
  })
  assert.equal(outputFiles.length, 1)
  fs.writeFileSync(adapter, outputFiles[0].contents, { flag: 'wx' })
  files['process.cjs'] = sha(adapter)
  await require('./ui-build.cjs')(path.resolve(panel))
  const styles = fs
    .readdirSync('out/renderer/assets')
    .filter((n) => /^client-[a-zA-Z0-9_-]+[.]css$/.test(n))
  assert.equal(styles.length, 1)
  const html = path.join(dir, 'panel.html')
  fs.writeFileSync(
    html,
    `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data:; media-src data:"><title>Orca R2 · Dusk</title><link rel="stylesheet" href="../renderer/assets/${styles[0]}"><style>html,body,#root{margin:0;height:100%}#root .settings-view-shell{display:block;overflow:auto}video{max-height:36vh;object-fit:contain}body{user-select:text}</style></head><body><div id="root"></div><script defer src="panel.js"></script></body></html>`,
    { flag: 'wx' }
  )
  files['panel.js'] = sha(panel)
  files['panel.html'] = sha(html)
  fs.writeFileSync(
    `${dir}/manifest.json`,
    JSON.stringify({ base, commit, version: stamp, locks, files, defaultEnabled: false })
  )
  fs.writeFileSync(
    'out/package.json.next',
    `${JSON.stringify({ ...pkg, commit, version: stamp, desktopBase: base })}\n`
  )
  fs.renameSync('out/package.json.next', 'out/package.json')
}
finish().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
