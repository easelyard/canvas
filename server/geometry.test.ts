import test from 'node:test'
import assert from 'node:assert/strict'
import { GeometryController, type Size } from './geometry.ts'

function fixture() {
  const writes: Size[] = []
  const events: unknown[] = []
  /** Whether the transport is gone, so that a resize throws. */
  const transport = { closed: false }
  const controller = new GeometryController<object>(
    { cols: 80, rows: 24 },
    (size) => {
      if (transport.closed) throw new Error('closed transport')
      writes.push(size)
    },
    (reason) => events.push(reason),
    () => events.push('failed'),
  )
  return { controller, writes, events, transport }
}

test('maximize takeover retains the original viewport and ignores the former owner', () => {
  const { controller } = fixture(),
    a = {},
    b = {}
  controller.begin(a, 'first', { cols: 140, rows: 45 })
  controller.begin(b, 'second', { cols: 160, rows: 50 })
  assert.equal(controller.state(a).owned, false)
  assert.equal(controller.state(b).owned, true)
  controller.update(a, 'first', { cols: 90, rows: 30 })
  controller.end(a, 'first')
  assert.deepEqual(controller.current, { cols: 160, rows: 50 })
  controller.end(b, 'second')
  assert.deepEqual(controller.current, { cols: 80, rows: 24 })
  assert.equal(controller.state(b).active, false)
})

test('a disconnected owner and a closing window give the size back, and nothing follows', () => {
  const { controller, writes } = fixture(),
    owner = {}
  controller.begin(owner, 'live', { cols: 140, rows: 45 })
  controller.end(owner)
  assert.deepEqual(controller.current, { cols: 80, rows: 24 })
  controller.begin(owner, 'shutdown', { cols: 140, rows: 45 })
  controller.close()
  assert.deepEqual(controller.current, { cols: 80, rows: 24 })
  controller.begin(owner, 'ignored', { cols: 120, rows: 40 })
  controller.persistent({ cols: 120, rows: 40 })
  assert.equal(controller.state(owner).active, false)
  assert.equal(writes.length, 4)
})

test('an unchanged viewport does not redraw the shell', () => {
  const { controller, writes } = fixture(),
    owner = {}
  controller.persistent({ cols: 80, rows: 24 })
  controller.begin(owner, 'focus', { cols: 140, rows: 45 })
  controller.update(owner, 'focus', { cols: 140, rows: 45 })
  assert.deepEqual(writes, [{ cols: 140, rows: 45 }])
})

test('an earlier focus of the same owner cannot resize or end its next one', () => {
  const { controller } = fixture(),
    owner = {}
  controller.begin(owner, 'first', { cols: 140, rows: 45 })
  controller.begin(owner, 'second', { cols: 160, rows: 50 })
  controller.update(owner, 'first', { cols: 150, rows: 45 })
  controller.end(owner, 'first')
  assert.deepEqual(controller.current, { cols: 160, rows: 50 })
  assert.equal(controller.state(owner).token, 'second')
  controller.end(owner, 'second')
  assert.deepEqual(controller.current, { cols: 80, rows: 24 })
})

test('a card resize during maximization updates the restore viewport without interrupting the owner', () => {
  const { controller } = fixture(),
    owner = {},
    other = {}
  controller.begin(owner, 'focus', { cols: 140, rows: 45 })
  controller.persistent({ cols: 100, rows: 32 })
  assert.deepEqual(controller.current, { cols: 140, rows: 45 })
  assert.equal(controller.state(owner).owned, true)
  controller.begin(other, 'takeover', { cols: 160, rows: 50 })
  controller.end(other, 'takeover')
  assert.deepEqual(controller.current, { cols: 100, rows: 32 })
})

test('a transport that is gone fails a resize, and never holds up the close', () => {
  const { controller, events, transport } = fixture(),
    owner = {}
  controller.begin(owner, 'live', { cols: 140, rows: 45 })
  transport.closed = true
  controller.update(owner, 'live', { cols: 150, rows: 45 })
  assert.equal(events.at(-1), 'failed')
  controller.close()
  assert.equal(events.at(-1), 'ended')
  assert.equal(controller.state(owner).active, false)
})
