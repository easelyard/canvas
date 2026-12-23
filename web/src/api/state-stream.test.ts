import test from 'node:test'
import assert from 'node:assert/strict'
import { readStateEvents } from './state-stream.ts'

test('state streaming reads UTF-8 and SSE fields across arbitrary network chunk boundaries', async () => {
  const bytes = new TextEncoder().encode(
    ': heartbeat\r\nevent: state\r\nid: instance:2\r\ndata: {"name":\r\ndata: "画布"}\r\n\r\nevent: unauthorized\ndata: {}\n\n',
  )
  let offset = 0
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset === bytes.length) {
        controller.close()
        return
      }
      const next = Math.min(bytes.length, offset + (offset % 5) + 1)
      controller.enqueue(bytes.slice(offset, next))
      offset = next
    },
  })
  const events: Array<{ event: string; data: string }> = []
  let chunks = 0
  await readStateEvents(
    stream,
    (event, data) => events.push({ event, data }),
    () => chunks++,
  )
  assert(chunks > 0, 'arriving bytes keep the stream from being taken for stuck')
  assert.deepEqual(
    events.map((item) => item.event),
    ['state', 'unauthorized'],
  )
  assert.deepEqual(JSON.parse(events[0]!.data), { name: '画布' })
  assert.equal(stream.locked, false)
})

test('state streaming releases a reader when its receiver rejects a frame', async () => {
  let cancelled = false
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('event: state\ndata: {}\n\n'))
    },
    cancel() {
      cancelled = true
    },
  })
  await assert.rejects(
    readStateEvents(stream, () => {
      throw new Error('stale context')
    }),
    /stale context/,
  )
  assert.equal(cancelled, true)
  assert.equal(stream.locked, false)
})
