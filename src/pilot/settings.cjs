const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const { sha } = require('./policy.cjs')
function settings(home, notify) {
  const controller = require('./controller.cjs').controller(home)
  const binding = JSON.parse(fs.readFileSync(path.join(home, 'binding.json')))
  const labels = {
    starting: '准备启动',
    sending: '正在传送',
    running: '执行中',
    accepted: '已接单',
    unknown: '等待对账',
    waiting: '等待上一步',
    queued: '排队中',
    failed: '失败',
    blocked: '已阻止',
    cancelled: '已取消',
    refused: '已拒绝',
    withdrawn: '已撤回',
    interrupted: '已中断',
    revoked: '已封存',
    success: '完成'
  }
  let busy = false
  function read() {
    const access = controller.access()
    const state = {
      source: access.source,
      approved: access.approved,
      disabled: access.disabled,
      steps: [],
      running: busy,
      canReconcile: false,
      canCollect: false,
      tests: 0
    }
    if (!access.last) {
      return state
    }
    const s = controller.status(access.last)
    Object.assign(state, { plan: s.plan, snapshot: s.snapshot, stale: s.stale })
    for (const j of s.steps) {
      const n =
        j.result?.steps
          ?.filter((x) => ['check', 'test'].includes(x.op))
          .reduce((a, x) => a + x.tests, 0) ?? 0
      const waiting = ['sending', 'unknown', 'accepted', 'starting', 'running'].includes(j.state)
      state.canReconcile ||= waiting
      const failed = [
        'failed',
        'blocked',
        'refused',
        'revoked',
        'cancelled',
        'interrupted',
        'withdrawn'
      ].includes(j.state)
      state.steps.push({
        name: ['编译与测试', '图形测试与绘制', '音画合成'][state.steps.length],
        host: j.host === 'win-wsl' ? 'WSL' : 'Windows',
        phase: labels[j.state],
        detail: n ? `${n} 项通过` : '',
        done: j.state === 'success',
        failed
      })
      state.tests += n
    }
    if (state.canReconcile && !busy) {
      state.problem = '原任务尚未确认。请先与原机对账，避免重复执行。'
    } else if (state.steps.some((j) => j.failed)) {
      state.problem = '任务已停止。未执行的后续步骤不会自动重跑。'
    } else if (!busy && state.steps.some((j) => j.phase === '排队中')) {
      state.problem = '请核对两端占用和工具版本，原任务仍在队列中。'
    }
    const last = s.steps.at(-1)?.result
    if (last?.phase === 'success' && last.output?.size) {
      const file = path.join(binding.out, 'dusk', s.snapshot, last.id, last.attempt, 'dusk.mp4')
      if (!fs.existsSync(file)) {
        state.canCollect = true
        state.problem = '导出完成，尚未收齐。可续传原件。'
      } else {
        assert(
          fs.realpathSync(file) === file &&
            fs.statSync(file).size === last.output.size &&
            last.output.size <= 8388608
        )
        const data = fs.readFileSync(file)
        assert(sha(data) === last.output.hash)
        Object.assign(state, {
          video: `data:video/mp4;base64,${data.toString('base64')}`,
          bytes: data.length,
          hash: last.output.hash
        })
      }
    }
    return state
  }
  let timer
  const watcher = fs.watch(home, (_, file) => {
    if (!file?.startsWith('queue.sqlite')) {
      return
    }
    clearTimeout(timer)
    timer = setTimeout(() => {
      try {
        notify(read())
      } catch {
        notify({ source: 'Dusk', disabled: true, steps: [], problem: '状态读取失败' })
      }
    }, 120)
  })
  async function invoke(op, arg) {
    const a = controller.access()
    if (op === 'read') {
      return read()
    }
    if (op === 'allow' || op === 'revoke') {
      controller.changeAccess(a.approval, op === 'allow')
      return read()
    }
    if (op === 'ask') {
      const before = read()
      if (
        !before.approved ||
        before.disabled ||
        before.running ||
        before.canReconcile ||
        before.steps.some((j) => j.phase === '排队中')
      ) {
        throw new Error('blocked')
      }
      busy = true
      let message
      try {
        message = await require('./ask.cjs').ask(home, arg)
      } catch (e) {
        message =
          e.message === 'outside'
            ? '仅接受合成样例的测试或预览需求。未发送。'
            : e.message === 'subscription'
              ? '当前订阅或额外用量设置未通过核验。未派发。'
              : '未确认会话结果。请查原任务，勿再次提交。'
      } finally {
        busy = false
      }
      return { ...read(), message }
    }
    assert(a.last && !a.disabled)
    if (op === 'collect') {
      await controller.collect(a.last)
    } else if (op === 'reconcile' || op === 'cancel') {
      await controller.reconcile(a.last, op === 'cancel')
    } else {
      throw new Error('unknown operation')
    }
    return read()
  }
  return {
    invoke,
    close() {
      clearTimeout(timer)
      watcher.close()
    }
  }
}
module.exports = { settings }
