// incremental-handle.test.mjs — 增量续写的写句柄 / 活 Session / 旧宿主直写三条路径。
//
// 锁定的契约（lib/host-session.mjs，上游 0.27.0 的 0.4.0 适配）：
//   1) 0.4.0 冷会话：open(id, 'write') → handle.append → flush → close；
//   2) 追加被拒时仍关闭句柄，且不会 flush 被拒批次；
//   3) open 的写租约错误原样上抛，不尝试旧式 append 或活会话回退；
//   4) 活 Session 持有写租约时走 Session.append + sessions.flush，保留 surfaceOp / sourceEventSeqs；
//   5) 旧宿主直写式 append 仍收到同一批预处理事件。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { appendHostEvents } from '../lib/host-session.mjs'

const events = [{ seq: 1, time: 10, type: 'session/end-seed', data: {} }]
const header = { version: 4, id: 'import-probe' }

function context({ handle, openFailure, live, legacyAppend } = {}) {
  const calls = []
  const persistence = {
    formatVersion: 4,
    list: async () => [{ header }],
  }
  if (legacyAppend) {
    persistence.append = async (id, batch) => {
      calls.push(['append', id, batch])
      legacyAppend.push(batch)
    }
  } else {
    persistence.open = async (id, access) => {
      calls.push(['open', id, access])
      if (openFailure) throw openFailure
      return handle
    }
  }
  const sessions = live ? {
    get: (id) => (id === 'import-probe' ? live : undefined),
    flush: async (session) => { calls.push(['flush-session', session]) },
  } : undefined
  return {
    calls,
    persistence,
    get: (name) => {
      if (name === 'sessionPersistence') return persistence
      if (name === 'sessions') return sessions
      return undefined
    },
  }
}

test('0.4.0 冷会话增量续写：open(id, write) → append → flush → close', async () => {
  const operations = []
  const handle = {
    append: async (value) => { operations.push(['append', value]) },
    flush: async () => { operations.push(['flush']) },
    close: async () => { operations.push(['close']) },
  }
  const ctx = context({ handle })
  await appendHostEvents(ctx, 'import-probe', events)
  assert.deepEqual(ctx.calls, [['open', 'import-probe', 'write']])
  assert.deepEqual(operations, [['append', events], ['flush'], ['close']])
})

test('追加被拒时写句柄仍会关闭，且不会 flush 被拒批次', async () => {
  const operations = []
  const failure = new Error('invalid event batch')
  const handle = {
    append: async () => { operations.push('append'); throw failure },
    flush: async () => { operations.push('flush') },
    close: async () => { operations.push('close') },
  }
  const ctx = context({ handle })
  await assert.rejects(appendHostEvents(ctx, 'import-probe', events), (error) => error === failure)
  assert.deepEqual(operations, ['append', 'close'])
  assert.deepEqual(ctx.calls, [['open', 'import-probe', 'write']])
})

test('写租约被占用时 open 的失败原样上抛，不尝试旧式 append 或活会话回退', async () => {
  const failure = new Error('session "import-probe" is already owned by an active write handle')
  const ctx = context({ openFailure: failure })
  await assert.rejects(appendHostEvents(ctx, 'import-probe', events), (error) => error === failure)
  assert.deepEqual(ctx.calls, [['open', 'import-probe', 'write']])
})

test('活 Session 持有写租约时走 Session.append + sessions.flush，不直接 open 写句柄', async () => {
  let seenInputs
  const live = { seq: 1, append(inputs) { seenInputs = inputs } }
  const ctx = context({ live })
  const ev = { seq: 1, type: 'turn/start', time: 2000, data: { turn: 2 }, surfaceOp: 'append', sourceEventSeqs: [0] }
  await appendHostEvents(ctx, 'import-probe', [ev])
  assert.deepEqual(ctx.calls, [['flush-session', live]])
  assert.equal(seenInputs.length, 1)
  assert.equal(seenInputs[0][0], 'turn/start')
  assert.deepEqual(seenInputs[0][1], { turn: 2 })
  assert.deepEqual(seenInputs[0][2], { surfaceOp: 'append', sourceEventSeqs: [0] })
})

test('旧宿主直写式 append 仍收到同一批预处理事件', async () => {
  const batches = []
  const ctx = context({ legacyAppend: batches })
  await appendHostEvents(ctx, 'import-probe', events)
  assert.deepEqual(batches, [events])
  assert.deepEqual(ctx.calls, [['append', 'import-probe', events]])
})
