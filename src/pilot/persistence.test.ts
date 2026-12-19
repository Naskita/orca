import { test } from 'vitest'
import assert from 'node:assert/strict'
import { names, route } from './policy.cjs'
import { requestText } from './ask.cjs'
test('reject ambiguous paths before any input is opened', () => {
  for (const values of [
    ['Dusk', 'dusk'],
    ['é', 'e\u0301'],
    ['aux.txt'],
    ['a.'],
    ['../x'],
    ['x:y'],
    ['a\0b'],
    ['a\nb']
  ]) {
    assert.throws(() => names(values))
  }
  assert.doesNotThrow(() => names(['cue.txt', 'level.txt']))
})
test('never expand unrecognized intents into host commands', () => {
  for (const value of ['finance', 'sms', '__proto__', 'constructor', 'preview;open']) {
    assert.throws(() => route(value))
  }
  assert.deepEqual(route('device'), [['local', 'preview-only']])
})
test('limit AI input to the approved sample vocabulary', () => {
  for (const sample of [
    '把场景调暗，跑测试，过了导出五秒预览。',
    '请帮我跑一下 Linux 测试',
    '导出一段预览'
  ]) {
    assert.equal(requestText(sample), sample)
  }
  for (const input of [
    '测试 /tmp/test',
    '测试\n密码',
    '短信',
    `测试${'一下'.repeat(46)}x`,
    '测试'.repeat(49)
  ]) {
    assert.throws(() => requestText(input))
  }
})
