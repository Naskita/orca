const fs = require('node:fs'),
  path = require('node:path'),
  assert = require('node:assert/strict')
const { execNativeFileSync: execFileSync } = require('./process.cjs')
const { createHash, randomUUID } = require('node:crypto')
const id = () => randomUUID().replaceAll('-', '')
const sha = (b) => createHash('sha256').update(b).digest('hex')
const canonical = (v) =>
  JSON.stringify(v, (_, x) =>
    x && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(
          Object.keys(x)
            .sort()
            .map((k) => [k, x[k]])
        )
      : x
  )
const hash = (v) => sha(canonical(v))
function names(list) {
  const seen = new Set()
  for (const n of list) {
    const key = n.normalize('NFC').toLowerCase()
    if (
      !n ||
      /[\\/:]|[ .]$/.test(n) ||
      Array.from(n).some((c) => c.charCodeAt(0) < 32) ||
      /^(?:con|nul|prn|aux|com\d|lpt\d)(\.|$)/i.test(n) ||
      seen.has(key)
    ) {
      throw new Error('unsafe path')
    }
    seen.add(key)
  }
}
function identity(root) {
  const info = fs.lstatSync(root)
  assert(info.isDirectory() && fs.realpathSync(root) === root)
  const git = (...args) =>
    execFileSync('/usr/bin/git', ['--no-optional-locks', '-C', root, ...args], {
      env: { PATH: '/usr/bin:/bin', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
      timeout: 1800,
      encoding: 'utf8',
      maxBuffer: 8192
    }).trim()
  assert(fs.lstatSync(path.join(root, '.git')).isDirectory())
  assert.equal(git('rev-parse', '--show-toplevel'), root)
  return {
    root,
    inode: info.ino,
    dev: info.dev,
    branch: git('symbolic-ref', 'HEAD'),
    remote: sha(git('remote', '-v')),
    head: git('rev-parse', 'HEAD')
  }
}
function capture(binding) {
  const root = binding.origin.root
  assert.equal(hash(identity(root)), hash(binding.origin), 'wrong project')
  const list = fs
    .readdirSync(root)
    .filter((n) => n !== '.git')
    .sort()
  names(list)
  const files = {},
    modes = {}
  for (const n of list) {
    if (!['cue.txt', 'level.txt'].includes(n)) {
      throw new Error('unapproved input')
    }
    const fd = fs.openSync(
      path.join(root, n),
      fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK
    )
    try {
      const st = fs.fstatSync(fd)
      assert(st.isFile() && st.size <= 4 && st.nlink === 1 && !(st.mode & 0o111))
      const b = fs.readFileSync(fd)
      assert(
        n === 'cue.txt'
          ? b.equals(Buffer.from('DUSK')) && binding.cue === sha(b)
          : /^(?:[4-9][0-9]|100)$/.test(b.toString('latin1'))
      )
      files[n] = b.toString('ascii')
      modes[n] = '100644'
    } finally {
      fs.closeSync(fd)
    }
  }
  assert(files['level.txt'])
  const index = execFileSync(
    '/usr/bin/git',
    ['--no-optional-locks', '-C', root, 'ls-files', '--stage', '-z'],
    { timeout: 2000, maxBuffer: 2048, encoding: 'utf8' }
  )
  assert(index.endsWith('\0') && /^100644 [a-f0-9]{40} 0\tlevel\.txt$/.test(index.slice(0, -1)))
  return { head: binding.origin.head, index: sha(index), files, modes, removed: ['retired.txt'] }
}
function snapshot(binding) {
  const m = capture(binding)
  assert.equal(hash(m), hash(capture(binding)), 'unstable input')
  return m
}
const recipes = {
  linux: [['win-wsl', 'linux']],
  native: [['win-native', 'native']],
  preview: [
    ['win-wsl', 'linux'],
    ['win-native', 'preview'],
    ['win-wsl', 'mux']
  ],
  negative: [
    ['win-wsl', 'negative'],
    ['win-native', 'preview'],
    ['win-wsl', 'mux']
  ],
  tree: [['win-native', 'tree']],
  device: [['local', 'preview-only']]
}
function route(intent) {
  if (!Object.hasOwn(recipes, intent)) {
    throw new Error('unapproved intent')
  }
  return recipes[intent]
}
module.exports = { route, id, identity, hash, sha, snapshot, canonical, names }
