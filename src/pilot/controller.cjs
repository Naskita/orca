const fs = require('node:fs'),
  path = require('node:path'),
  assert = require('node:assert/strict')
const { DatabaseSync } = require('node:sqlite')
const { connect } = require('./bridge.cjs')
const { route, id, hash, sha, snapshot, canonical } = require('./policy.cjs')
const closed = ['success', 'cancelled', 'refused', 'revoked', 'interrupted', 'failed']
const elapsed = (start) => Math.round(performance.now() - start)
function localFile(file, data) {
  const tmp = `${file}.${id()}`
  fs.writeFileSync(tmp, data, { flag: 'wx', mode: 0o600, flush: true })
  fs.renameSync(tmp, file)
}
function controller(home) {
  const read = (n) => JSON.parse(fs.readFileSync(path.join(home, `${n}.json`)))
  const binding = read('binding'),
    routes = read('routes')
  assert(
    fs.statSync(home).uid === process.getuid() &&
      binding.owner === process.getuid() &&
      (fs.statSync(home).mode & 0o077) === 0
  )
  const db = new DatabaseSync(path.join(home, 'queue.sqlite'))
  db.exec(
    "PRAGMA busy_timeout=3000;PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS plans(id TEXT PRIMARY KEY, data TEXT); CREATE TABLE IF NOT EXISTS jobs(gen INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT UNIQUE,plan TEXT,idx INTEGER,state TEXT,packet TEXT,result TEXT,cancel INTEGER DEFAULT 0, UNIQUE(plan,idx)); CREATE UNIQUE INDEX IF NOT EXISTS home ON jobs((1)) WHERE state IN ('sending','unknown','running','accepted','starting');"
  )
  db.exec(
    'CREATE TABLE IF NOT EXISTS grants(project TEXT PRIMARY KEY,digest TEXT,active INTEGER,changed INTEGER); CREATE TABLE IF NOT EXISTS metrics(id TEXT PRIMARY KEY,data TEXT)'
  )
  assert(binding.policy === 3 && binding.allowed === 'synthetic' && binding.project === 'dusk')
  for (const host of ['win-native', 'win-wsl']) {
    const cfg = routes[host]
    for (const [k, v] of Object.entries(binding.hosts[host])) {
      assert.equal(cfg[k], v)
    }
    assert(cfg.pin.protocol === 3 && cfg.pin.host === host && !cfg.pin.admin)
  }
  const approval = hash({ binding, routes })
  const sql = (s) => db.prepare(s)
  function tx(fn) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const r = fn()
      db.exec('COMMIT')
      return r
    } catch (e) {
      db.exec('ROLLBACK')
      throw e
    }
  }
  function access() {
    const row = sql('SELECT * FROM grants WHERE project=?').get(binding.project)
    const disabled = fs.existsSync(path.join(home, 'disabled')) || process.env.ORCA_R2 !== '1'
    const approved = row?.digest === approval && !!row.active
    const last = sql('SELECT plan FROM jobs ORDER BY gen DESC LIMIT 1').get()
    return {
      disabled,
      approved,
      approval,
      source: 'Mac · Dusk',
      destinations: ['WSL', 'Windows'],
      allowed: ['level.txt', 'cue.txt'],
      last: last?.plan
    }
  }
  function changeAccess(confirm, allow) {
    assert.equal(confirm, approval)
    assert.equal(typeof allow, 'boolean')
    return tx(() => {
      if (allow) {
        assert(!access().disabled)
        snapshot(binding)
        assert.equal(hash({ binding: read('binding'), routes: read('routes') }), approval)
      } else {
        sql("UPDATE jobs SET state='withdrawn' WHERE state IN ('waiting','queued')").run()
      }
      sql(
        'INSERT INTO grants VALUES(?,?,?,?) ON CONFLICT(project) DO UPDATE SET digest=excluded.digest,active=excluded.active,changed=excluded.changed'
      ).run(binding.project, approval, +allow, Date.now())
      return access()
    })
  }
  function enabled() {
    const current = access()
    assert(
      !current.disabled &&
        current.approved &&
        hash({ binding: read('binding'), routes: read('routes') }) === approval,
      'unbound project'
    )
  }
  const canInspect = () =>
    assert(
      process.env.ORCA_R2 === '1' && !fs.existsSync(path.join(home, 'disabled')),
      'pilot disabled'
    )
  function plan(intent) {
    enabled()
    const steps = route(intent)
    if (intent === 'device') {
      return { local: true, reason: '仅预览，硬件操作未授权' }
    }
    if (intent === 'native' && routes['win-native'].allowNative !== true) {
      return { steps, blocked: '本次 MSVC 样例验证额度已用完' }
    }
    const manifest = snapshot(binding)
    const p = {
      id: id(),
      intent,
      manifest,
      snapshot: hash(manifest),
      binding: hash(binding),
      steps: steps.map(([host, recipe]) => ({
        host,
        recipe,
        pin: routes[host].pin,
        id: id(),
        attempt: id()
      }))
    }
    sql('INSERT INTO plans VALUES(?,?)').run(p.id, canonical(p))
    return {
      id: p.id,
      digest: hash(p),
      snapshot: p.snapshot,
      steps,
      reasons: steps.map(
        ([, recipe]) =>
          ({
            linux: 'g++ 与 Linux 测试环境',
            preview: 'Windows D3D11 与媒体组件',
            mux: 'FFmpeg 与音频时间线',
            tree: 'Windows Job Object',
            negative: '预期失败的测试'
          })[recipe]
      )
    }
  }
  function load(key) {
    assert(/^[0-9a-f]{32}$/.test(key))
    const p = JSON.parse(sql('SELECT data FROM plans WHERE id=?').get(key).data)
    assert.equal(p.binding, hash(binding))
    return p
  }
  const jobs = (key) => sql('SELECT * FROM jobs WHERE plan=? ORDER BY idx').all(key)
  function status(key) {
    const p = load(key)
    let stale = true
    try {
      stale = hash(snapshot(binding)) !== p.snapshot
    } catch {
      /* changed or unreadable source */
    }
    return {
      plan: key,
      snapshot: p.snapshot,
      stale,
      steps: jobs(key).map((j) => ({
        request: j.id,
        host: p.steps[j.idx].host,
        state: j.state,
        gen: j.gen,
        cancel: !!j.cancel,
        metrics: JSON.parse(sql('SELECT data FROM metrics WHERE id=?').get(j.id)?.data ?? 'null'),
        result: JSON.parse(j.result)
      }))
    }
  }
  function diagnose(key) {
    const state = status(key)
    const p = load(key)
    const records = state.steps.map((j, i) => {
      const r = j.result
      const step = p.steps[i]
      const unresolved = ['sending', 'unknown', 'running', 'accepted', 'starting'].includes(j.state)
      return {
        request: j.request,
        generation: j.gen,
        attempt: step.attempt,
        host: j.host,
        digest: r?.digest ?? (jobs(key)[i]?.packet ? sha(jobs(key)[i].packet) : null),
        boot: step.pin.boot,
        toolchain: step.pin.tools,
        state: j.state,
        lastConfirmed: r?.at ?? null,
        scope: r?.scope ?? null,
        pid: r?.pid ?? null,
        created: r?.created ?? null,
        empty: r?.empty ?? null,
        cancelRequested: j.cancel,
        needs: unresolved ? ['原执行端同一代次的终态回执', '整棵进程树已退出的证明'] : []
      }
    })
    return {
      plan: key,
      snapshot: p.snapshot,
      records,
      action: records.some((r) => r.needs.length)
        ? '保持锁定。仅对账原端，不能重新提交或换机。'
        : '无待核对的执行请求。'
    }
  }
  function enqueue(key, proof) {
    enabled()
    const p = load(key)
    assert.equal(proof, hash(p))
    return tx(() => {
      enabled()
      const old = jobs(key)
      if (old.length) {
        return false
      }
      assert.equal(hash(snapshot(binding)), p.snapshot)
      for (const [i, s] of p.steps.entries()) {
        sql('INSERT INTO jobs(id,plan,idx,state) VALUES(?,?,?,?)').run(
          s.id,
          key,
          i,
          i ? 'waiting' : 'queued'
        )
      }
      return true
    })
  }
  function claim() {
    enabled()
    return tx(() => {
      enabled()
      if (
        sql(
          "SELECT gen FROM jobs WHERE state IN ('sending','unknown','running','accepted','starting')"
        ).get()
      ) {
        return null
      }
      const j = sql("SELECT * FROM jobs WHERE state='queued' ORDER BY gen LIMIT 1").get()
      if (!j) {
        return null
      }
      const p = load(j.plan),
        s = p.steps[j.idx],
        cfg = routes[s.host]
      let upstream = j.idx ? JSON.parse(jobs(j.plan)[j.idx - 1].result).output : null
      if (s.recipe === 'mux') {
        upstream = { hash: upstream.hash, size: upstream.size, request: p.steps[j.idx - 1].id }
      } else if (upstream) {
        assert.equal(hash(upstream.data), upstream.hash)
      }
      const packet = {
        id: j.id,
        attempt: s.attempt,
        gen: j.gen,
        plan: p.id,
        step: j.idx,
        recipe: s.recipe,
        client: cfg.client,
        pin: s.pin,
        upstream,
        snapshot: p.snapshot,
        manifest: p.manifest
      }
      assert(j.gen > cfg.high && hash(cfg.pin) === hash(s.pin))
      sql("UPDATE jobs SET state='sending',packet=? WHERE gen=?").run(canonical(packet), j.gen)
      return packet
    })
  }
  function apply(packet, r) {
    assert.equal(r.digest, hash(packet))
    assert.equal(r.id, packet.id)
    assert.equal(r.gen, packet.gen)
    assert.equal(r.attempt, packet.attempt)
    assert.equal(r.snapshot, packet.snapshot)
    assert.equal(hash(r.pin), hash(packet.pin))
    assert(Number.isSafeInteger(r.seq) && r.seq > 0)
    if (r.phase === 'interrupted') {
      assert(r.sealed && r.changedBoot && r.changedBoot !== packet.pin.boot)
    }
    if (closed.includes(r.phase)) {
      assert(r.empty === true && (!r.steps || r.steps.every((s) => s.active === 0)))
      if (r.phase === 'success') {
        assert(
          r.starts === 1 &&
            r.steps.length > 0 &&
            r.steps.every((s) => s.exit === 0 && !s.before && !s.timeout && !s.cancelled)
        )
        const expected = {
          linux: ['linux', 'check'],
          preview: ['test', 'render'],
          mux: ['mux'],
          native: ['compile', 'test'],
          tree: ['tree']
        }[packet.recipe]
        assert.deepEqual(
          r.steps.map((s) => s.op),
          expected
        )
        for (const s of r.steps) {
          if (['test', 'check'].includes(s.op)) {
            assert.equal(s.tests, s.op === 'test' ? 6 : 2)
          }
        }
        if (['mux', 'preview'].includes(packet.recipe)) {
          assert(
            r.output.size > 16000 &&
              r.output.size <= 8388608 &&
              /^[a-f0-9]{64}$/.test(r.output.hash)
          )
        }
        for (const [n, s] of Object.entries(packet.manifest.files)) {
          assert.equal(r.bytes[n], sha(s))
        }
      }
    }
    assert([...closed, 'accepted', 'starting', 'running', 'unknown'].includes(r.phase))
    tx(() => {
      const j = sql('SELECT * FROM jobs WHERE id=?').get(r.id)
      assert.equal(j.packet, canonical(packet))
      if (closed.includes(j.state) || (j.result && JSON.parse(j.result).seq >= r.seq)) {
        return
      }
      sql('UPDATE jobs SET state=?,result=? WHERE id=?').run(r.phase, canonical(r), j.id)
      if (r.phase === 'success' && !j.cancel) {
        assert(typeof j.idx === 'number' && Number.isSafeInteger(j.idx) && j.idx >= 0)
        sql("UPDATE jobs SET state='queued' WHERE plan=? AND idx=? AND state='waiting'").run(
          j.plan,
          j.idx + 1
        )
      } else if (closed.includes(r.phase)) {
        sql("UPDATE jobs SET state='blocked' WHERE plan=? AND state='waiting'").run(j.plan)
      }
    })
  }
  const channel = async (packet) => {
    const cfg = routes[packet.pin.host],
      b = await connect(home, cfg.host)
    return { b, entry: b.join(b.root, cfg.versionDir, 'worker.py') }
  }
  async function audit() {
    const start = performance.now()
    const peers = await Promise.all(
      ['win-wsl', 'win-native'].map(async (host) => {
        const cfg = routes[host],
          token = id(),
          { b, entry } = await channel({ pin: cfg.pin })
        await b.start([entry, 'audit', cfg.client, token], 6500)
        const r = JSON.parse(await b.read(`${token}.json`))
        assert.equal(r.token, token)
        return { host, compatible: hash(cfg.pin) === hash(r.pin), pending: r.pending, high: r.high }
      })
    )
    return { peers, elapsedMs: elapsed(start) }
  }
  async function send(packet, drop = false) {
    const start = performance.now()
    const times = { request: packet.id }
    try {
      const { b, entry } = await channel(packet)
      times.connectMs = elapsed(start)
      const body = canonical(packet)
      const args = [packet.client, packet.id, hash(packet)]
      assert(Buffer.byteLength(body) <= 8192)
      times.inputBytes = Buffer.byteLength(body)
      const reserve = performance.now()
      await b.start([entry, 'reserve', ...args], 7000)
      times.reserveMs = elapsed(reserve)
      const upload = performance.now()
      enabled()
      await b.put(`${packet.id}-input.txt`, body)
      times.uploadVerifiedMs = elapsed(upload)
      const dispatch = performance.now()
      enabled()
      const command = await b.start([entry, 'dispatch', ...args], 95000, drop)
      if (drop) {
        throw new Error('response discarded')
      }
      const readStart = performance.now()
      const r = JSON.parse(await b.read(`${packet.id}.json`))
      times.receiptMs = elapsed(readStart)
      times.dispatchMs = command.createMs
      times.waitMs = command.waitMs
      times.launchAndWaitMs = Math.round(readStart - dispatch)
      times.executionMs = Math.round(
        r.steps?.reduce((n, item) => n + 1000 * (item.end - item.begin), 0) ?? 0
      )
      times.intermediateMs = r.intermediateMs
      times.roundtripMs = elapsed(start)
      apply(packet, r)
      return { ...times, phase: r.phase }
    } catch (e) {
      sql("UPDATE jobs SET state='unknown' WHERE id=? AND state='sending'").run(packet.id)
      return {
        request: packet.id,
        phase: 'unknown',
        error: String(e.message).slice(0, 92),
        ms: elapsed(start)
      }
    }
  }
  async function pump(drop = false) {
    const calls = []
    const pending = () =>
      sql(
        "SELECT 1 FROM jobs WHERE state IN ('sending','unknown','running','accepted','starting')"
      ).get()
    if (pending() || !sql("SELECT 1 FROM jobs WHERE state='queued'").get()) {
      return calls
    }
    enabled()
    const proof = await audit()
    if (pending()) {
      return calls
    }
    for (const peer of proof.peers) {
      const high = sql(
        "SELECT coalesce(max(gen),0) AS hi FROM jobs WHERE packet IS NOT NULL AND json_extract(packet,'$.pin.host')=?"
      ).get(peer.host).hi
      if (!peer.compatible || peer.pending.length || peer.high !== high) {
        return [{ phase: 'held', reason: '两端代次、占用或工具指纹不符，保持排队。', audit: proof }]
      }
    }
    for (;;) {
      const packet = claim()
      if (!packet) {
        break
      }
      const outcome = await send(packet, drop)
      if (!calls.length) {
        outcome.auditMs = proof.elapsedMs
      }
      calls.push(outcome)
      if (outcome.phase === 'success' && packet.recipe === 'mux') {
        const started = performance.now()
        try {
          outcome.downloaded = (await collect(packet.plan)).reports.at(-1).blocks.length
          outcome.receiveMs = elapsed(started)
        } catch (e) {
          outcome.receiveError = e.code || 'collect pending'
        }
      }
      sql('INSERT OR IGNORE INTO metrics(id,data) VALUES (?,?)').run(packet.id, canonical(outcome))
      if (!closed.includes(outcome.phase) || !access().approved) {
        break
      }
    }
    return calls
  }
  async function reconcile(key, cancel = false, seal) {
    canInspect()
    const j = tx(() => {
      const rows = jobs(key)
      if (cancel) {
        sql(
          "UPDATE jobs SET cancel=1,state=CASE WHEN state IN ('queued','waiting') THEN 'withdrawn' ELSE state END WHERE plan=? AND state NOT IN ('success','cancelled','refused','revoked','failed')"
        ).run(key)
      }
      return rows.find((a) => a.packet && !closed.includes(a.state))
    })
    if (!j) {
      return status(key)
    }
    const packet = JSON.parse(j.packet),
      { b, entry } = await channel(packet)
    const get = async () => {
      const token = id()
      await b.start([entry, 'inspect', packet.client, j.id, hash(packet), token], 7000)
      const reply = JSON.parse(await b.read(`${token}.json`))
      assert(reply.id === j.id && reply.token === token)
      return reply.record
    }
    let r
    try {
      r = await get()
      if (!r && seal) {
        assert.equal(seal, hash(packet))
        const blob = Buffer.from(canonical(packet)).toString('base64url')
        await b.start(
          [entry, 'revoke', packet.client, blob + '='.repeat((4 - (blob.length % 4)) % 4)],
          7000
        )
        r = await get()
      }
      if (!r) {
        throw new Error('no receipt')
      }
      apply(packet, r)
      if ((cancel || j.cancel) && r.phase === 'running') {
        await b.start(
          [entry, 'cancel', packet.client, j.id, hash(packet), r.scope, r.created],
          7500
        )
        r = await get()
        apply(packet, r)
      }
    } catch (error) {
      sql(
        "UPDATE jobs SET state='unknown' WHERE id=? AND state IN ('sending','starting','accepted','running')"
      ).run(j.id)
      throw error
    }
    if (closed.includes(r.phase) && access().approved) {
      if (r.phase === 'success' && packet.recipe === 'mux') {
        await collect(key)
      }
      await pump()
    }
    return status(key)
  }
  async function collect(key, fault) {
    const state = status(key),
      reports = []
    for (const j of jobs(key)) {
      const r = JSON.parse(j.result)
      if (!r || !closed.includes(r.phase)) {
        continue
      }
      const dir = path.join(binding.out, 'dusk', r.snapshot, r.id, r.attempt)
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
      assert.equal(fs.realpathSync(dir), dir)
      const receipt = path.join(dir, 'receipt.json')
      if (!fs.existsSync(receipt)) {
        localFile(receipt, canonical(r))
      }
      assert.equal(fs.readFileSync(receipt, 'utf8'), canonical(r))
      const item = { request: r.id, receipt, blocks: [] }
      reports.push(item)
      if (!r.output?.size || j.idx !== state.steps.length - 1) {
        continue
      }
      const file = path.join(dir, 'dusk.mp4')
      if (!fs.existsSync(file)) {
        assert(typeof j.id === 'string' && j.id === r.id)
        const { b } = await channel(JSON.parse(j.packet)),
          g = await b.grant(`${j.id}.mp4`)
        assert(
          g.size === r.output.size &&
            g.size <= 8388608 &&
            r.output.blocks.length === Math.ceil(g.size / 262144)
        )
        const chunks = []
        for (const [i, h] of r.output.blocks.entries()) {
          const part = path.join(dir, `${i}.part`),
            offset = i * 262144
          let data = fs.existsSync(part) ? fs.readFileSync(part) : null
          if (!data || sha(data) !== h) {
            const block = await b.rpc('files.readTerminalArtifactChunk', {
              ...g.params,
              offset,
              length: 262144
            })
            data = Buffer.from(block.contentBase64, 'base64')
            assert(
              data.length === Math.min(262144, g.size - offset) &&
                data.length === block.bytesRead &&
                sha(data) === h
            )
            localFile(part, data)
            item.blocks.push(i)
          }
          chunks.push(data)
          if (fault && i === 1) {
            return { incomplete: true, reports }
          }
        }
        const bytes = Buffer.concat(chunks)
        assert.equal(sha(bytes), r.output.hash)
        const tmp = `${file}.${id()}`
        fs.writeFileSync(tmp, bytes, { flag: 'wx', flush: true })
        try {
          fs.linkSync(tmp, file)
        } catch (e) {
          if (e.code !== 'EEXIST') {
            throw e
          }
        }
      }
      assert.equal(sha(fs.readFileSync(file)), r.output.hash)
      item.file = file
    }
    return { stale: state.stale, reports }
  }
  return {
    plan,
    enqueue,
    status,
    diagnose,
    reconcile,
    collect,
    pump,
    load,
    access,
    changeAccess,
    audit
  }
}
module.exports = { controller }
