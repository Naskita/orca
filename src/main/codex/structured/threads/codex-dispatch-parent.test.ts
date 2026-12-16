import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it } from 'vitest'
import { openCodexThread } from './codex-structured-thread-open'

it('keeps simultaneous dispatches attached to one clean parent and never copies a later conversation', async () => {
  const home = await mkdtemp(join(tmpdir(), 'orca-dispatch-'))
  const parents = new Map<string, Record<string, unknown>>()
  let serial = 0
  const connection = {
    async request(method: string, args: Record<string, unknown> = {}) {
      const id = String(args.threadId)
      switch (method) {
        case 'thread/start': {
          const thread = {
            id: String(++serial),
            originator: 'orca_desktop',
            historyMode: args.historyMode,
            threadSource: args.threadSource,
            preview: '',
            path: join(home, 'sessions', 'file')
          }
          parents.set(thread.id, thread)
          return { thread }
        }
        case 'thread/read':
          return { thread: parents.get(id) }
        case 'thread/turns/list':
          return { data: [] }
        case 'thread/unsubscribe':
        case 'thread/inject_items':
          return {}
        case 'thread/fork':
          return {
            thread: { id: String(++serial), attachedToThreadId: args.attachToSource ? id : null }
          }
        default:
          throw new Error(method)
      }
    }
  }
  const launch = { cwd: home, codexHome: home, resumeThreadId: null }
  const open = (handle: string) =>
    openCodexThread(
      connection,
      {
        ...launch,
        commandEnv: { ORCA_TERMINAL_HANDLE: handle }
      },
      1000
    )
  try {
    const [first, second] = await Promise.all([open('structworker_a'), open('structworker_b')])
    const parent = first.thread?.attachedToThreadId
    expect(typeof parent).toBe('string')
    expect(second.thread?.attachedToThreadId).toBe(parent)
    expect(second.threadId).not.toBe(first.threadId)
    expect((await open('term_a')).thread?.attachedToThreadId).toBeUndefined()
    const original = parents.get(String(parent))!
    original.preview = 'An unrelated user message'
    const next = await open('structworker_c')
    expect(next.thread?.attachedToThreadId).toBeTypeOf('string')
    expect(next.thread?.attachedToThreadId).not.toBe(parent)
  } finally {
    await rm(home, { force: true, recursive: true })
  }
})
