const path = require('node:path')
const fs = require('node:fs')
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { connect, sha } = require('../bridge.cjs')

async function main() {
  const [home, mode, key, proof] = process.argv.slice(2)
  assert(['audit', 'submit', 'inspect', 'fetch'].includes(mode))
  assert(/^[a-f0-9]{32}$/.test(key) && /^[a-f0-9]{64}$/.test(proof))
  const dir = path.join(home, 'jobs', key)
  const cfg = JSON.parse(fs.readFileSync(path.join(home, 'routes.json')))['win-wsl']
  const pin = JSON.parse(fs.readFileSync(path.join(home, 'pin.json')))
  const b = await connect(home, 'win-wsl')
  // Check the deployed programs before handing control to the remote interpreter.
  for (const name of ['host.py', 'check_icons.py']) {
    assert.equal(sha(await b.read(name)), pin.sources[name])
  }
  async function call(op) {
    const nonce = randomUUID().replaceAll('-', '')
    const r = await b.start(
      [b.join(b.root, 'host.py'), op, cfg.client, key, proof, nonce],
      op === 'dispatch' ? 72000 : 12500
    )
    const reply = JSON.parse(await b.read(`${nonce}.json`))
    assert(reply.id === key && reply.proof === proof && reply.nonce === nonce)
    assert.deepEqual(reply.pin, pin)
    if (reply.record) {
      assert(reply.record.id === key && reply.record.proof === proof)
    }
    return { ...reply, r }
  }
  if (mode === 'submit') {
    const raw = fs.readFileSync(path.join(dir, 'packet.json'))
    assert(raw.length <= 262144 && sha(raw) === proof)
    const a = await call('audit')
    if (a.record) {
      return a
    }
    assert(a.ledger.every((j) => j.empty && j.starts <= 1))
    const check = await call('reserve')
    if (check.record) {
      return check
    }
    const start = performance.now()
    await b.put(`${key}-input.txt`, raw.toString())
    const uploadMs = Math.round(performance.now() - start)
    assert(!fs.existsSync(path.join(home, 'disabled')))
    return { ...(await call('dispatch')), uploadMs, inputBytes: raw.length }
  }
  const a = await call(mode === 'audit' ? 'audit' : 'inspect')
  if (mode !== 'fetch') {
    return a
  }
  const rec = a.record
  assert(rec?.empty && rec.phase === 'success' && rec.starts === 1)
  const o = rec.output
  const { size, params } = await b.grant(`${key}.mp4`)
  assert(
    size === o.bytes &&
      size > 1024 &&
      size <= 8388608 &&
      o.blocks.length === Math.ceil(size / 262144)
  )
  const pieces = [],
    downloaded = []
  for (const [i, hash] of o.blocks.entries()) {
    const filename = path.join(dir, `piece-${i}`)
    let chunk = fs.existsSync(filename) ? fs.readFileSync(filename) : null
    if (!chunk || sha(chunk) !== hash) {
      const r = await b.rpc('files.readTerminalArtifactChunk', {
        ...params,
        offset: i * 262144,
        length: Math.min(262144, size - i * 262144)
      })
      chunk = Buffer.from(r.contentBase64, 'base64')
      assert(chunk.length === r.bytesRead && sha(chunk) === hash)
      const tmp = `${filename}.${randomUUID()}`
      fs.writeFileSync(tmp, chunk, { flag: 'wx', flush: true, mode: 0o600 })
      fs.renameSync(tmp, filename)
      downloaded.push(i)
    }
    pieces.push(chunk)
  }
  const film = Buffer.concat(pieces)
  assert(film.length === o.bytes && sha(film) === o.hash)
  const target = path.join(dir, 'preview.mp4')
  if (!fs.existsSync(target)) {
    const tmp = `${target}.${randomUUID()}`
    fs.writeFileSync(tmp, film, { flag: 'wx', flush: true, mode: 0o600 })
    fs.linkSync(tmp, target)
  }
  assert.equal(sha(fs.readFileSync(target)), o.hash)
  return { ...a, downloaded }
}
main()
  .then((x) => {
    process.stdout.write(JSON.stringify(x), () => process.exit(0))
  })
  .catch((e) => {
    console.error(e.code || e.name)
    process.exit(1)
  })
