import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CompletionReads } from './completion-reads.ts'
import { LiveTerminal } from './live-terminal.ts'
import { LayoutConflict } from './model.ts'
import { TerminalChannel, type TerminalSocket } from './terminal-channels.ts'
import { connectFixture } from './test-connect.ts'
import { fakeTransport } from './test-window.ts'

test('a late maximize request cannot resize a held terminal but can after release', async (t) => {
  const f = await connectFixture(t)
  const target = {
    terminalId: f.terminalId('build'),
    connection: f.connection.name,
    window: 'build',
  }
  const agent = f.store.automation.start('Agent', f.connection.id, undefined, undefined, '')
  const { proc } = fakeTransport()
  const sizes: number[][] = []
  proc.resize = (cols, rows) => void sizes.push([cols, rows])
  const terminal = new LiveTerminal({
    connection: f.runtimeConnection,
    terminalId: target.terminalId,
    nativeTabId: 'build',
    handle: { connect: async () => proc, cleanup: async () => {} },
    proc,
    size: { cols: 80, rows: 24 },
    reads: new CompletionReads(f.store),
    onClose() {},
    states: [
      {
        message: (id) => f.automation.windowState(id),
        locksInput: (id) => f.automation.locked(id),
      },
    ],
  })
  const channel = new TerminalChannel(
    { send() {} } as unknown as TerminalSocket,
    1,
    'view-one',
    1,
    false,
  )
  terminal.join(channel)
  const maximize = () =>
    channel.emit('message', { type: 'focus-resize-begin', token: 'resize', cols: 100, rows: 32 })
  try {
    f.store.automation.take(agent, target, true)
    terminal.publishState(f.automation.windowState(target.terminalId))
    maximize()
    channel.emit('message', { type: 'focus-resize-update', token: 'resize', cols: 101, rows: 28 })
    assert.equal(terminal.expanded, false)
    const card = f.store.canvases.windowSize(target.terminalId)
    assert.throws(
      () => f.store.canvases.setWindowSize(target.terminalId, { width: card.width + 10 }),
      LayoutConflict,
    )
    assert.deepEqual(f.store.canvases.windowSize(target.terminalId), card)
    // A global font change can alter the normal grid even without a layout edit.
    terminal.setNormalSize({ cols: 84, rows: 25 })
    assert.deepEqual(sizes, [])
    f.store.automation.release(target, 'release')
    // As TerminalManager.publish does: read the normal size, then tell the browsers.
    terminal.setNormalSize({ cols: 84, rows: 25 })
    terminal.publishState(f.automation.windowState(target.terminalId))
    maximize()
    assert.equal(terminal.expanded, true)
    channel.emit('message', { type: 'focus-resize-end', token: 'resize' })
    assert.equal(terminal.expanded, false)
    assert.deepEqual(sizes, [
      [84, 25],
      [100, 32],
      [84, 25],
    ])
  } finally {
    await terminal.close()
  }
})

test('a size change during a takeover reaches a window nobody watches once it is released', async (t) => {
  const f = await connectFixture(t)
  const { proc } = fakeTransport()
  const sizes: number[][] = []
  proc.resize = (cols, rows) => void sizes.push([cols, rows])
  let locked = true
  const terminal = new LiveTerminal({
    connection: f.runtimeConnection,
    terminalId: f.terminalId('build'),
    nativeTabId: 'build',
    handle: { connect: async () => proc, cleanup: async () => {} },
    proc,
    size: { cols: 80, rows: 24 },
    reads: new CompletionReads(f.store),
    onClose() {},
    states: [{ message: () => ({}), locksInput: () => locked }],
  })
  try {
    terminal.setNormalSize({ cols: 100, rows: 30 })
    assert.deepEqual(sizes, [])
    locked = false
    terminal.setNormalSize({ cols: 100, rows: 30 })
    terminal.publishState({})
    assert.deepEqual(sizes, [[100, 30]])
  } finally {
    await terminal.close()
  }
})
