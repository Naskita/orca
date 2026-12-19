const assert = require('node:assert/strict')
const { controller } = require('./controller.cjs')
process.umask(0o077)
const c = controller(process.env.ORCA_R2_HOME)
const [op, arg, proof] = process.argv.slice(2)
async function main() {
  if (op === 'binding') {
    return c.access()
  }
  if (op === 'revoke-binding') {
    return c.changeAccess(arg, false)
  }
  if (op === 'seal-missing') {
    assert(/^[0-9a-f]{64}$/.test(proof))
    return c.reconcile(arg, false, proof)
  }
  if (op === 'audit') {
    return c.audit()
  }
  if (op === 'plan') {
    assert(['linux', 'native', 'device', 'preview'].includes(arg))
    return c.plan(arg)
  }
  if (op === 'submit') {
    const fresh = c.enqueue(arg, proof)
    return { fresh, calls: fresh ? await c.pump() : [], ...c.status(arg) }
  }
  if (op === 'diagnose') {
    return c.diagnose(arg)
  }
  if (op === 'status') {
    return c.status(arg)
  }
  if (op === 'collect') {
    return c.collect(arg)
  }
  if (op === 'reconcile' || op === 'cancel') {
    return c.reconcile(arg, op === 'cancel')
  }
  throw new Error('plan | submit | status | diagnose | collect | reconcile | cancel')
}
main()
  .then((x) => {
    console.log(JSON.stringify(x))
    process.exit(0)
  })
  .catch((e) => {
    console.error(e.code || e.name, '未确认。请按原编号查询。')
    process.exit(1)
  })
