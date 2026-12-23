import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { TerminalUploads, type TerminalUploadState } from './uploads.ts'

type Readiness = 'ready' | 'waiting' | 'unavailable'

function fixture(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const terminal = { readiness: 'ready' as Readiness, online: true }
  const shown: (TerminalUploadState | undefined)[] = []
  const sent: { type: string; id: string }[] = []
  const puts: PromiseWithResolvers<void>[] = []
  const ended: (string | undefined)[] = []
  const uploads: TerminalUploads = new TerminalUploads({
    readiness: () => terminal.readiness,
    unavailableReason: () => 'Unavailable',
    focus() {},
    send: (message) => {
      if (terminal.online) sent.push(message as (typeof sent)[number])
      return terminal.online
    },
    put: (_path, _file, signal) => {
      const put = Promise.withResolvers<void>()
      puts.push(put)
      signal.addEventListener('abort', () => put.reject(signal.reason))
      return put.promise
    },
    changed: (state) => {
      shown.push(state)
      // A terminal asks again after every change of its state.
      uploads.next()
    },
  })
  const begun = () => sent.findLast(({ type }) => /begin|composer-send/.test(type))!
  return {
    terminal,
    uploads,
    sent,
    puts,
    ended,
    /** What the card shows now. */
    get shown() {
      return shown.at(-1)
    },
    /** What the card has shown, without repeats. */
    get history() {
      return shown
        .map((state) => state && `${state.name} ${state.state}`)
        .filter((state, index, all) => state !== all[index - 1])
    },
    get types() {
      return sent.map(({ type }) => type)
    },
    /** The server's word on the batch begun last. */
    report: (state: string, fields: Record<string, unknown> = {}) =>
      uploads.receive({ type: 'upload-progress', id: begun().id, state, ...fields }),
    accept: (...urls: unknown[]) => uploads.receive({ type: 'upload-ready', id: begun().id, urls }),
    compose: (name = '', fileCount = 0) =>
      uploads.enqueueStored(
        { type: 'composer-send' },
        {
          name,
          fileCount,
          started() {},
          done: (error) => {
            ended.push(error)
            uploads.next()
          },
        },
      ),
  }
}
const file = (name: string, content = 'text') => new File([content], name)
const settled = () => new Promise<void>((resolve) => setImmediate(resolve))

test('files go up one after the other and the last one completes the batch', async (t) => {
  const f = fixture(t)
  f.uploads.enqueue([file('a.txt'), file('b.txt')])
  assert.deepEqual(f.sent, [
    {
      type: 'upload-begin',
      id: '1',
      files: [
        { name: 'a.txt', size: 4 },
        { name: 'b.txt', size: 4 },
      ],
      parts: undefined,
    },
  ])
  f.accept('/api/uploads/one', '/api/uploads/two')
  assert.equal(f.puts.length, 1)
  assert.equal(f.uploads.transferring, true)
  f.puts[0]!.resolve()
  await settled()
  f.report('uploading', { transferred: 4, total: 8 })
  assert.equal(f.shown?.transferred, 4)
  f.puts[1]!.resolve()
  await settled()
  assert.equal(f.shown?.state, 'completed')
  assert.equal(f.uploads.transferring, false)
  t.mock.timers.tick(1800)
  assert.equal(f.shown, undefined)
})

test('a file queued behind a composer send starts from nothing when that ends', (t) => {
  const f = fixture(t)
  f.compose('plan.pdf', 1)
  f.uploads.enqueue([file('b.txt')])
  assert.equal(f.shown?.queued, 1)
  f.report('uploading', { transferred: 900, total: 1000 })
  f.report('completed', { transferred: 1000, total: 1000 })
  assert.deepEqual(f.ended, [undefined])
  assert.deepEqual(f.history.slice(-2), ['b.txt waiting', 'b.txt preparing'])
  assert.deepEqual([f.shown?.transferred, f.shown?.total, f.shown?.queued], [0, 4, 0])
})

test('a file given while a cancellation is confirmed goes up afterwards', async (t) => {
  for (const answer of ['cancelled', 'failed', undefined]) {
    const f = fixture(t)
    f.uploads.enqueue([file('a.txt')])
    f.accept('/api/uploads/one')
    f.uploads.enqueue([file('dropped.txt')])
    f.uploads.cancel()
    assert.equal(f.shown?.queued, 0)
    f.uploads.enqueue([file('b.txt')])
    await settled()
    assert.equal(f.shown?.cancelling, true)
    assert.deepEqual(f.types, ['upload-begin', 'upload-cancel'])
    // The aborted request can reach the server first; without any answer the wait has an end.
    if (answer) f.report(answer)
    else t.mock.timers.tick(5000)
    assert.deepEqual([f.shown?.name, f.shown?.state], ['b.txt', 'preparing'])
    assert.equal(f.shown?.cancelling, undefined)
    t.mock.timers.reset()
  }
})

test('a batch the server begins after its cancellation is cancelled again', (t) => {
  const f = fixture(t)
  f.uploads.enqueue([file('a.txt')])
  f.uploads.cancel()
  f.accept('/api/uploads/one')
  assert.deepEqual(f.types, ['upload-begin', 'upload-cancel', 'upload-cancel'])
  assert.equal(f.puts.length, 0)
  f.report('cancelled')
  assert.equal(f.shown?.state, 'cancelled')
  t.mock.timers.tick(1800)
  assert.equal(f.shown, undefined)

  f.compose()
  f.uploads.cancel()
  f.report('uploading')
  assert.deepEqual(f.types.slice(3), ['composer-send', 'upload-cancel', 'upload-cancel'])
  f.report('cancelled')
  assert.equal(f.ended.length, 1)
})

test('the reason files were refused stays while others wait and go up', (t) => {
  const f = fixture(t)
  f.terminal.readiness = 'waiting'
  f.uploads.enqueue([file('a.txt')])
  f.uploads.enqueue(Array.from({ length: 65 }, () => file('many.txt')))
  assert.match(f.shown!.rejected!, /too large/i)
  f.uploads.next()
  assert.match(f.shown!.rejected!, /too large/i)
  assert.equal(f.shown?.state, 'waiting')
  f.terminal.readiness = 'ready'
  f.uploads.next()
  assert.equal(f.shown?.state, 'preparing')
  assert.match(f.shown!.rejected!, /too large/i)
  f.uploads.enqueue([file('b.txt')])
  assert.equal(f.shown?.rejected, undefined)
})

test('with nothing in the queue a refusal is shown for a while', (t) => {
  const f = fixture(t)
  f.terminal.readiness = 'unavailable'
  f.uploads.enqueue([file('a.txt')])
  assert.deepEqual([f.shown?.state, f.shown?.error], ['failed', 'Unavailable'])
  t.mock.timers.tick(6000)
  assert.equal(f.shown, undefined)
})

test('what waits is given up when its terminal is no longer there', (t) => {
  const f = fixture(t)
  f.terminal.readiness = 'waiting'
  f.uploads.enqueue([file('a.txt')])
  f.compose()
  f.terminal.readiness = 'unavailable'
  f.uploads.next()
  assert.deepEqual(f.ended, ['Unavailable'])
  assert.deepEqual([f.shown?.state, f.shown?.error], ['failed', 'Unavailable'])
  assert.deepEqual(f.sent, [])
})

test('a failure names its file and ends what waits behind it', async (t) => {
  const f = fixture(t)
  f.uploads.enqueue([file('a.txt')])
  f.compose()
  f.accept('/api/uploads/one')
  f.puts[0]!.reject(new Error('Offline'))
  await settled()
  assert.match(f.shown!.error!, /^a\.txt: /)
  assert.deepEqual(f.types, ['upload-begin', 'upload-failed'])
  assert.deepEqual(f.ended, [f.shown!.error])
  assert.equal(f.uploads.hasPending, false)
})

test('a file goes only to an upload path of its server', (t) => {
  for (const urls of [[], ['/api/uploads/one', '/api/uploads/two'], ['/api/state'], [undefined]]) {
    const f = fixture(t)
    f.uploads.enqueue([file('a.txt')])
    f.accept(...urls)
    assert.equal(f.puts.length, 0)
    assert.equal(f.shown?.state, 'failed')
    assert.deepEqual(f.types, ['upload-begin', 'upload-cancel'])
    t.mock.timers.reset()
  }
})

test('a server that does not answer, or cannot be told, fails the batch', (t) => {
  const f = fixture(t)
  f.uploads.enqueue([file('a.txt')])
  t.mock.timers.tick(30_000)
  assert.equal(f.shown?.state, 'failed')
  assert.deepEqual(f.types, ['upload-begin', 'upload-cancel'])
  f.terminal.online = false
  f.compose()
  assert.equal(f.ended.length, 1)
  assert.equal(f.shown?.state, 'failed')
})

test('clearing the queue tells every sender and shows nothing', (t) => {
  const f = fixture(t)
  f.compose()
  f.compose()
  f.uploads.clear()
  assert.equal(f.ended.length, 2)
  assert.deepEqual(f.types, ['composer-send'])
  assert.equal(f.shown, undefined)
})
