import { setImmediate as tick, setTimeout as sleep } from 'node:timers/promises'
import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { createCoreClient, windowProgress } from './client.ts'
import { coreHyperlink } from './compose.ts'
import type { CoreDocument } from './document.ts'
import { CoreLayout } from './layout.ts'
import { CoreRpc, CoreRpcError, CoreStream, type CoreNotification } from './rpc.ts'
import { SELECTED } from '../herdr/screen.ts'
import type { WindowMetadata } from '../../shared/window-metadata.ts'
import type { MouseArea } from '../../shared/terminal-mouse.ts'
import { GhosttyTerminal } from '../ghostty/terminal.ts'
import { askedPaths, gridColumns, shownContent, watch } from '../test-grid.ts'

function fixture(split = false, subscriptionSeq = 0) {
  const terminal = {
    address: 't1',
    labels: {} as Record<string, string>,
    state: 'live',
    status: { state: 'working' },
    turn: 0,
    cols: 80,
    rows: 10,
    cwd: '/tmp',
    pid: 123,
  }
  const terminals = split ? [terminal, { ...terminal, address: 't2', pid: 124 }] : [terminal]
  const document: CoreDocument = {
    spaces: [
      {
        id: 'space',
        name: 'Space',
        folder: '/tmp',
        tabs: [
          {
            id: 'tab',
            name: 'Tab',
            root: {
              id: 'tab',
              type: 'row',
              children: [{ id: 'pane', type: 'block', content: { terminal: 't1' } }],
            },
          },
        ],
      },
    ],
  }
  if (split)
    document.spaces[0]!.tabs[0]!.root.children!.push({
      id: 'second',
      type: 'block',
      content: { terminal: 't2' },
    })
  let onEvent: ((event: CoreNotification) => void | Promise<void>) | undefined
  const failures: Error[] = [],
    sent: Array<{ channel: number; kind: number; data: Buffer }> = [],
    attached: string[] = [],
    streams: CoreStream[] = []
  const controls: {
    attachGate?: Promise<void>
    failAttach?: boolean
    labelGate?: Promise<void>
    labelStarted?(): void
    documentVersion: number
    listCalls: number
    documentWrites: number
    missingReadFails?: boolean
  } = { documentVersion: 1, listCalls: 0, documentWrites: 0 }
  const rpc = {
    connected: true,
    hello: { core: { id: 'core', name: 'Fixture' }, version: '0.1.22' },
    async call(method: string, params: Record<string, unknown>) {
      if (method === 'server.status') return { core: { id: 'core' }, version: '0.1.22' }
      if (method === 'terminal.list') {
        controls.listCalls++
        return { terminals: structuredClone(terminals) }
      }
      if (method === 'doc.get')
        return { value: structuredClone(document), version: controls.documentVersion }
      if (method === 'doc.set') {
        assert.equal(params.version, controls.documentVersion)
        Object.assign(document, structuredClone(params.value))
        controls.documentWrites++
        return { version: ++controls.documentVersion }
      }
      if (method === 'terminal.get') {
        if (controls.missingReadFails) throw new Error('Read unavailable')
        const found = terminals.find((item) => item.address === params.terminal)
        if (!found) throw new CoreRpcError({ message: 'No terminal', data: { kind: 'not_found' } })
        return structuredClone(found)
      }
      if (method === 'terminal.label') {
        controls.labelStarted?.()
        await controls.labelGate
        Object.assign(terminal.labels, params.labels)
        return structuredClone(terminal)
      }
      throw new Error('Unexpected fixture method: ' + method)
    },
    async attach(params: { terminal: string }) {
      const pane = terminals.find((terminal) => terminal.address === params.terminal)!
      const next = attached.length ? new CoreStream(attached.length + 1, rpc) : stream
      attached.push(params.terminal)
      streams.push(next)
      await controls.attachGate
      if (controls.failAttach) throw new Error('Attach unavailable')
      return { terminal: structuredClone(pane), stream: next }
    },
    async subscribe(_params: unknown, callback: typeof onEvent) {
      onEvent = callback
      return {
        snapshot: { seq: subscriptionSeq, terminals: structuredClone(terminals) },
        start() {},
        close() {},
      }
    },
    onClose() {
      return { [Symbol.dispose]() {} }
    },
    send(channel: number, kind: number, data: Buffer) {
      sent.push({ channel, kind, data })
    },
    retire() {},
    fail(error: Error) {
      failures.push(error)
    },
  } as unknown as CoreRpc
  const stream = new CoreStream(1, rpc),
    layout = new CoreLayout(rpc)
  let eventSequence = subscriptionSeq
  const notification = async (
    method: CoreNotification['method'],
    params: Record<string, unknown>,
    seq = ++eventSequence,
  ) => {
    eventSequence = Math.max(eventSequence, seq)
    await onEvent?.({ method, params: { ...params, seq } })
    await tick()
  }
  const event = (type: string, data: Record<string, unknown>, seq?: number) =>
    notification('event', { terminal: 't1', type, data }, seq)
  return {
    rpc,
    stream,
    streams,
    attached,
    controls,
    layout,
    terminal,
    terminals,
    document,
    sent,
    failures,
    event,
    notification,
  }
}

const FIRST_PAINT = '\x1b[?9001l'
const paint = (stream: CoreStream, data: string) =>
  stream.receive({ kind: 'data', data: Buffer.from(data) })
const settle = async () => {
  await tick()
  await tick()
  await tick()
}
/** Opens the fixture tab; it resolves once every visible pane has painted. */
async function start(
  t: TestContext,
  f: ReturnType<typeof fixture>,
  options: { cols?: number; rows?: number; syncTimeoutMs?: number } = {},
) {
  const { rpc, layout } = f
  const size = { cols: 20, rows: 6 }
  const tab = { spaceId: 'space', tabId: 'tab' }
  const client = await createCoreClient({ rpc, layout, ...tab, ...size, ...options })
  t.after(() => client.kill())
  return client
}
/** Opens the fixture tab with a first paint for each of its visible panes. */
async function open(
  t: TestContext,
  f: ReturnType<typeof fixture>,
  screens: string | string[] = '',
  options?: Parameters<typeof start>[2],
) {
  const opening = start(t, f, options)
  await tick()
  for (const [index, screen] of [screens].flat().entries())
    paint(f.streams[index]!, screen + FIRST_PAINT)
  return opening
}
/** Writes each input once the one before it has taken effect. */
async function enter(client: Client, ...inputs: string[]) {
  for (const input of inputs) {
    client.write(input)
    await tick()
    await client.completionFence()
  }
}
const collect = <T>(events: { subscribe(listener: (value: T) => void): unknown }) => {
  const values: T[] = []
  events.subscribe((value) => values.push(value))
  return values
}
type Client = Awaited<ReturnType<typeof start>>
const shownTab = (client: Client) =>
  client.completionSnapshot()?.windows.find((window) => window.id === 'tab')
/** What the client sent to programs, by channel. */
const typed = (f: ReturnType<typeof fixture>) =>
  f.sent
    .filter((frame) => frame.kind === 0)
    .map((frame) => [frame.channel, frame.data.toString()] as const)
const copied = (seen: ReturnType<typeof watch>) =>
  Buffer.from(seen.clipboard.at(-1)!, 'base64').toString()

test('subscription sequence waterline rejects stale Core events after the initial snapshot', async (t) => {
  const f = fixture(false, 103)
  f.terminal.turn = 0
  f.terminal.status = { state: 'working' }
  const client = await open(t, f)
  const notifications = collect(client.notifications)
  await f.event('status', { status: { state: 'idle' } }, 101)
  await f.event('turn', { turn: 1 }, 102)
  assert.equal(
    notifications.length,
    0,
    'the older idle/turn backlog after the subscription snapshot cannot synthesize Done',
  )
  const frame = await client.completionSnapshot()
  assert.equal(frame?.windows[0]?.status, 'working')
  assert.equal(f.terminal.turn, 0)
  assert.equal(
    f.controls.listCalls,
    0,
    'the sequence and terminal data come from the same subscription snapshot',
  )
  await f.event('status', { status: { state: 'idle' } }, 104)
  await f.event('turn', { turn: 1 }, 105)
  assert.equal(notifications.length, 1, 'a live completion after the snapshot is still delivered')
  await f.event('turn', { turn: 1 }, 105)
  await f.event('status', { status: { state: 'working' } }, 104)
  assert.equal(notifications.length, 1, 'duplicate sequence numbers cannot repeat a completion')
  assert.equal(shownTab(client)?.status, 'done')
})

test('an initial completed snapshot is state, not a new completion notification', async (t) => {
  const f = fixture(false, 20)
  f.terminal.turn = 3
  f.terminal.status.state = 'idle'
  const client = await open(t, f)
  const notifications = collect(client.notifications)
  await f.event('turn', { turn: 3 }, 20)
  assert.equal(shownTab(client)?.status, 'done')
  assert.equal(notifications.length, 0)
})

test('a heartbeat outdates earlier events, and a turn without a status does not ring', async (t) => {
  const f = fixture(false, 20)
  const client = await open(t, f)
  const notifications = collect(client.notifications)
  await f.notification('heartbeat', {}, 30)
  await f.event('status', { status: { state: 'idle' } }, 29)
  await f.event('turn', { turn: 1 }, 30)
  assert.equal(shownTab(client)?.status, 'working')
  // An agent that left its shell.
  await f.event('status', { status: null }, 31)
  await f.event('turn', { turn: 1 }, 32)
  assert.equal(notifications.length, 0)
  await f.event('status', { status: { state: 'idle' } }, 33)
  await f.event('turn', { turn: 2 }, 34)
  assert.equal(notifications.length, 1)
})

test('missed-event recovery uses its own snapshot and does not replay old completion events', async (t) => {
  const f = fixture(false, 20)
  const client = await open(t, f)
  const notifications = collect(client.notifications)
  const snapshot = { ...structuredClone(f.terminal), turn: 5 }
  f.terminal.status.state = 'idle'
  f.terminal.turn = 8
  await f.notification('missed', { terminals: [snapshot] }, 50)
  assert.equal(
    f.controls.listCalls,
    0,
    'a separately sampled list cannot replace the sequenced snapshot',
  )
  assert.equal(shownTab(client)?.status, 'working')
  await f.event('status', { status: { state: 'idle' } }, 49)
  await f.event('turn', { turn: 6 }, 50)
  assert.equal(notifications.length, 0)
  assert.equal(shownTab(client)?.status, 'working')
  await f.event('status', { status: { state: 'idle' } }, 51)
  await f.event('turn', { turn: 6 }, 52)
  assert.equal(notifications.length, 1)
  await f.notification('missed', { terminals: [{ ...snapshot, turn: 1 }] }, 50)
  assert.equal(shownTab(client)?.panes[0]?.completion?.sequence, 6)
  await assert.rejects(
    f.notification('missed', { terminals: null }, 53),
    /Invalid core recovery snapshot/u,
  )
  assert.equal(
    f.controls.listCalls,
    0,
    'invalid protocol recovery cannot silently fall back to an unsequenced snapshot',
  )
})

test('moving a tab between spaces keeps its stream and routes pane actions to its new space', async (t) => {
  const f = fixture()
  const client = await open(t, f)
  const source = f.document.spaces[0]!
  f.document.spaces.push({ ...source, id: 'other', tabs: source.tabs.splice(0) })
  f.controls.documentVersion++
  await f.event('doc', {})
  await client.paneAction(
    { bootId: 'core', paneId: 'pane', name: '' },
    { action: 'rename', name: 'Moved' },
  )
  assert.equal(shownTab(client)?.panes[0]?.name, 'Moved')
  assert.deepEqual(f.attached, ['t1'])
})

test('a document event reads no terminal list and leaves the ordered terminal state alone', async (t) => {
  const f = fixture(false, 20)
  const client = await open(t, f)
  f.terminal.turn = 5
  await f.event('doc', {}, 21)
  assert.equal(f.controls.listCalls, 0)
  assert.equal(shownTab(client)?.panes[0]?.stateSequence, 0)
  await f.event('turn', { turn: 1 }, 22)
  assert.equal(shownTab(client)?.panes[0]?.stateSequence, 1)
})

test('native lifecycle events ignore unplaced terminals and replace restarted streams', async (t) => {
  const f = fixture(false, 20)
  const client = await open(t, f, 'BEFORE')
  const exits = collect(client.exit)
  f.terminal.turn = 5
  const other = { ...structuredClone(f.terminal), address: 't2', turn: 7 }
  await f.notification('event', { terminal: 't2', type: 'created', data: other }, 21)
  const windows = client.completionSnapshot()!.windows
  assert.equal(windows.find((window) => window.id === 'tab')?.panes[0]?.stateSequence, 0)
  assert.equal(windows.length, 1)
  assert.equal(f.controls.listCalls, 0, 'lifecycle records do not sample unrelated future state')
  await f.event('status', { status: null }, 22)
  await f.event('lost', { reason: 'signaled', exit_code: null, signal: 9, finished_ms: null }, 23)
  assert.equal(shownTab(client)?.status, 'unknown')
  await f.notification(
    'event',
    {
      terminal: 't2',
      type: 'finished',
      data: { reason: 'exited', exit_code: 0, signal: null, finished_ms: 100 },
    },
    24,
  )
  assert(
    !client.completionSnapshot()?.windows.some((window) => window.id === 't2'),
    'unplaced terminals never appear in the layout',
  )
  Object.assign(f.terminal, { turn: 2, status: { state: 'working' }, pid: 999 })
  await f.event('restarted', structuredClone(f.terminal), 25)
  assert.deepEqual(f.attached, ['t1', 't1'])
  assert(
    f.sent.some((frame) => frame.channel === 1 && frame.kind === 2),
    'the old attach stream is closed',
  )
  paint(f.streams[1]!, 'AFTER' + FIRST_PAINT)
  await settle()
  assert.equal((await shownContent(client))?.[0]?.lines[0]?.trim(), 'AFTER')
  f.terminals.length = 0
  await f.event('removed', {}, 26)
  assert.deepEqual(
    exits,
    [{ exitCode: 0, reason: 'removed' }],
    'removing the last native tab closes its view',
  )
})

test('confirmed Core EOF closes an explicit tab once and preserves the retained terminal record', async (t) => {
  const f = fixture()
  const client = await open(t, f, 'FINAL')
  const exits = collect(client.exit)
  await f.event('finished', { reason: 'exited', exit_code: 0, finished_ms: 100 })
  f.stream.receive({ kind: 'close', reason: { reason: 'exited', exit_code: 0 } })
  await settle()
  assert.deepEqual(f.document.spaces, [])
  assert.deepEqual(exits, [{ exitCode: 0, reason: 'removed' }])
  assert.equal(f.controls.documentWrites, 1)
  assert.equal(
    f.controls.listCalls,
    0,
    'closure never replaces the ordered terminal mirror with a newer list',
  )
  assert.equal(f.terminals.length, 1, 'layout cleanup does not destroy the retained Core record')
  assert.deepEqual(f.failures, [])
})

test('a split pane finishing leaves its live sibling connected and the last exit closes the tab', async (t) => {
  const f = fixture(true)
  const client = await open(t, f, ['PANE0', 'PANE1'], { cols: 40 })
  const exits = collect(client.exit)
  // The terminal channel can finish before the subscription channel catches up.
  f.streams[0]!.receive({ kind: 'close', reason: { reason: 'exited', exit_code: 0 } })
  await settle()
  assert.deepEqual(
    shownTab(client)?.panes.map((pane) => pane.id),
    ['second'],
  )
  assert.deepEqual(exits, [])
  await f.event('finished', { reason: 'exited', exit_code: 0, finished_ms: 100 })
  assert.equal(f.controls.documentWrites, 1, 'later global event does not repeat the document edit')
  paint(f.streams[1]!, '\r\nSTILL LIVE')
  await tick()
  assert((await shownContent(client))?.[0]?.lines.some((line) => line.includes('STILL LIVE')))
  await f.notification('event', {
    terminal: 't2',
    type: 'finished',
    data: { reason: 'exited', exit_code: 0, finished_ms: 200 },
  })
  assert.deepEqual(f.document.spaces, [])
  assert.deepEqual(exits, [{ exitCode: 0, reason: 'removed' }])
})

test('recoverable lost terminals and transport-only stream endings do not remove their document panes', async (t) => {
  const f = fixture(),
    before = structuredClone(f.document)
  const client = await open(t, f, 'READY')
  const exits = collect(client.exit)
  f.stream.receive({ kind: 'close', reason: { reason: 'signaled', signal: 9 } })
  await f.event('lost', { reason: 'signaled', pid: null, signal: 9 })
  assert.deepEqual(f.document, before)
  assert.deepEqual(exits, [])
  await f.event('restarted', { ...f.terminal, pid: 999, reason: null })
  await tick()
  paint(f.streams[1]!, 'RECOVERED' + FIRST_PAINT)
  await settle()
  assert((await shownContent(client))?.[0]?.lines.some((line) => line.includes('RECOVERED')))
  f.streams[1]!.receive({ kind: 'close', reason: { reason: 'disconnected' } })
  await settle()
  assert.deepEqual(f.document, before)
  assert.equal(f.controls.documentWrites, 0)
  assert.deepEqual(exits, [])
})

test('initial and missed snapshots reconcile already finished panes without attaching or emitting completion', async (t) => {
  const initial = fixture()
  Object.assign(initial.terminal, { state: 'finished', reason: 'exited' })
  await assert.rejects(start(t, initial), /closed|paint/u)
  assert.deepEqual(initial.document.spaces, [])
  assert.deepEqual(initial.attached, [])
  const f = fixture()
  const client = await open(t, f, 'READY')
  const notices = collect(client.notifications),
    exits = collect(client.exit)
  await f.notification(
    'missed',
    { terminals: [{ ...f.terminal, state: 'finished', reason: 'exited' }] },
    40,
  )
  assert.deepEqual(f.document.spaces, [])
  assert.deepEqual(notices, [])
  assert.deepEqual(exits, [{ exitCode: 0, reason: 'removed' }])
})

test('missing snapshot records need confirmed absence, not failed discovery, before removing a pane', async (t) => {
  for (const unavailable of [false, true]) {
    const f = fixture(),
      before = structuredClone(f.document)
    f.terminals.length = 0
    f.controls.missingReadFails = unavailable
    if (unavailable) {
      const client = await start(t, f)
      assert.deepEqual(f.document, before)
      assert.equal(f.controls.documentWrites, 0)
      client.kill()
    } else {
      await assert.rejects(start(t, f), /closed|paint/u)
      assert.deepEqual(f.document.spaces, [])
    }
  }
})

test('missed snapshots recover ended streams and initial waiting panes without a restarted event', async (t) => {
  for (const initiallyWaiting of [false, true]) {
    const f = fixture()
    if (initiallyWaiting) Object.assign(f.terminal, { reason: 'signaled', pid: null })
    const opening = start(t, f)
    await tick()
    if (!initiallyWaiting) paint(f.stream, 'BEFORE' + FIRST_PAINT)
    const client = await opening
    const notices = collect(client.notifications)
    if (!initiallyWaiting) {
      f.stream.receive({ kind: 'close', reason: { reason: 'signaled', signal: 9 } })
      await f.event('lost', { reason: 'signaled', pid: null })
    }
    Object.assign(f.terminal, { reason: null, pid: 999 })
    await f.notification('missed', { terminals: [structuredClone(f.terminal)] }, 50)
    assert.deepEqual(f.attached, initiallyWaiting ? ['t1'] : ['t1', 't1'])
    const recovered = f.streams.at(-1)!
    paint(recovered, 'RECOVERED' + FIRST_PAINT)
    await client.completionFence()
    assert.equal((await shownContent(client))?.[0]?.lines[0]?.trim(), 'RECOVERED')
    client.write('x')
    await client.completionFence()
    assert.deepEqual(typed(f), [[recovered.channel, 'x']])
    assert.equal(f.controls.documentWrites, 0)
    assert.deepEqual(notices, [], 'recovery restores state without replaying agent notifications')
    await f.notification('missed', { terminals: [structuredClone(f.terminal)] }, 51)
    assert.equal(f.streams.at(-1), recovered, 'a healthy stream survives a later snapshot')
  }
})

test('native snapshots and events clean up unopened tabs without attaching their streams', async (t) => {
  for (const missed of [false, true]) {
    const f = fixture()
    const hidden = { ...structuredClone(f.terminal), address: 't2', pid: 456 }
    f.terminals.push(hidden)
    for (const id of ['hidden-one', 'hidden-two'])
      f.document.spaces[0]!.tabs.push({
        id,
        name: id,
        root: { id: `${id}-pane`, type: 'block', content: { terminal: 't2' } },
      })
    const client = await open(t, f, 'VISIBLE')
    Object.assign(hidden, { state: 'finished', reason: 'exited' })
    if (missed) await f.notification('missed', { terminals: structuredClone(f.terminals) }, 50)
    else
      await f.notification('event', {
        terminal: 't2',
        type: 'finished',
        data: { reason: 'exited' },
      })
    assert.deepEqual(
      f.document.spaces[0]!.tabs.map((tab) => tab.id),
      ['tab'],
    )
    assert.deepEqual(
      client.completionSnapshot()?.windows.map((window) => window.id),
      ['tab'],
    )
    assert.deepEqual(f.attached, ['t1'])
    assert.equal(f.controls.documentWrites, 1, 'all confirmed references share one CAS update')
  }
})

test('non-exit finished records retain their layout while Core owns recovery', async (t) => {
  for (const reason of ['server_stop', 'host_shutdown', 'holder_lost', 'stopped_by_restart']) {
    const f = fixture(),
      before = structuredClone(f.document)
    Object.assign(f.terminal, { state: 'finished', reason, pid: null })
    await start(t, f)
    assert.deepEqual(f.document, before)
    assert.equal(f.controls.documentWrites, 0)
    assert.deepEqual(f.attached, [])
    Object.assign(f.terminal, { state: 'live', reason: null, pid: 999 })
    await f.notification('missed', { terminals: structuredClone(f.terminals) }, 50)
    assert.deepEqual(f.attached, ['t1'])
  }
})

test('a missing-record lookup cannot commit an old layout after a newer pane action', async (t) => {
  const f = fixture()
  const client = await open(t, f, 'READY')
  const { promise: gate, resolve: release } = Promise.withResolvers<void>()
  const { promise: entered, resolve: started } = Promise.withResolvers<void>()
  const call = f.rpc.call.bind(f.rpc)
  f.rpc.call = async (method: string, params = {}) => {
    if (method === 'terminal.get' && params.terminal === 'missing') {
      started()
      await gate
      return { ...structuredClone(f.terminal), address: 'missing' } as never
    }
    return call(method, params)
  }
  try {
    f.document.spaces[0]!.tabs[0]!.root.children!.push({
      id: 'new-pane',
      type: 'block',
      content: { terminal: 'missing' },
    })
    f.controls.documentVersion = 2
    const delayed = f.event('doc', {})
    await entered
    f.document.spaces[0]!.tabs[0]!.root.children!.pop()
    f.controls.documentVersion = 3
    await client.paneAction(
      { bootId: 'core', paneId: 'pane', name: '' },
      { action: 'rename', name: 'New title' },
    )
    release()
    await delayed
    assert.deepEqual(
      shownTab(client)?.panes.map((pane) => ({ id: pane.id, name: pane.name })),
      [{ id: 'pane', name: 'New title' }],
    )
    assert.deepEqual(f.attached, ['t1'], 'the obsolete missing pane never attaches')
  } finally {
    release()
  }
})

test('an unsequenced action result cannot close panes using different terminal facts', async (t) => {
  const f = fixture(),
    before = structuredClone(f.document)
  const client = await open(t, f, 'READY')
  f.layout.paneAction = async () => f.layout.snapshot()
  Object.assign(f.terminal, { state: 'finished', reason: 'exited' })
  await client.paneAction(
    { bootId: 'core', paneId: 'pane', name: '' },
    { action: 'rename', name: 'Ignored' },
  )
  assert.deepEqual(f.document, before)
  assert.equal(f.controls.documentWrites, 0)
  assert.equal(shownTab(client)?.status, 'working')
  await f.event('finished', { reason: 'exited' })
  assert.deepEqual(f.document.spaces, [], 'the sequenced terminal fact still closes the pane')
})

test('a delayed seen-label write cannot replace newer event state with its response-time snapshot', async (t) => {
  const f = fixture(false, 20)
  f.terminal.turn = 1
  f.terminal.status.state = 'idle'
  const client = await open(t, f)
  await tick()
  await client.completionFence()
  const { promise: started, resolve: notify } = Promise.withResolvers<void>()
  const { promise: gate, resolve: release } = Promise.withResolvers<void>()
  f.controls.labelStarted = notify
  f.controls.labelGate = gate
  const acknowledgement = client.acknowledgeCompletion!('pane', { bootId: 'core', sequence: 1 })
  await started
  await f.event('status', { status: { state: 'working' } }, 21)
  await f.event('turn', { turn: 2 }, 22)
  f.terminal.status.state = 'idle'
  f.terminal.turn = 3
  release()
  await acknowledgement
  assert.equal(f.terminal.labels['herdr.seen'], '1')
  assert.equal(f.controls.listCalls, 0)
  assert.equal(shownTab(client)?.status, 'working')
  assert.equal(shownTab(client)?.panes[0]?.stateSequence, 2)
  await f.event('labels', { labels: { 'herdr.seen': '1' } }, 23)
  assert.equal(
    shownTab(client)?.status,
    'working',
    'the actual ordered label event does not read a later task',
  )
})

test('widening a narrow core view attaches newly exposed panes before publishing the expanded frame', async (t) => {
  const f = fixture(true)
  const client = await open(t, f, 'LEFT', { cols: 2 })
  const seen = watch(client),
    frames = collect(client.painted)
  await tick()
  assert.deepEqual(f.attached, ['t1'])
  const before = frames.length
  client.resize(40, 6)
  await settle()
  assert.deepEqual(
    f.attached,
    ['t1', 't2'],
    'newly exposed panes attach without an unrelated core event',
  )
  assert.equal(frames.length, before, "wait for the newly exposed pane's complete paint")
  paint(f.streams[1]!, 'RIGHT' + FIRST_PAINT)
  await settle()
  assert(!seen.text.includes('Terminal unavailable'))
  assert.deepEqual(
    (await shownContent(client))?.map((pane) => pane.lines[0]?.trim()),
    ['LEFT', 'RIGHT'],
  )
  assert.equal(f.failures.length, 0)
})

test('a core window publishes its metadata only when it changed, a cleared title too', async (t) => {
  const f = fixture()
  const client = await open(t, f)
  const titles: string[] = []
  client.metadata.subscribe((value) => titles.push(value.panes[0]!.terminalTitle!))
  await f.event('title', { title: 'Task title' })
  const published = titles.length
  await f.event('title', { title: 'Task title' })
  await f.event('keep', { keep: true })
  assert.equal(titles.length, published)
  await f.event('title', { title: '' })
  assert.deepEqual(titles.slice(published), [''])
})

test('a new metadata subscriber never receives an older value after a newer one', async (t) => {
  const f = fixture()
  const client = await open(t, f)
  await f.event('title', { title: 'Old' })
  const titles: string[] = []
  // The update is queued before the subscription's own delivery of what is current.
  const updating = f.event('title', { title: 'New' })
  client.metadata.subscribe((value) => titles.push(value.panes[0]!.terminalTitle!))
  await updating
  assert.deepEqual(titles, ['New'])
})

test('rapid core resize retires a late pane attachment and can reveal it again', async (t) => {
  const f = fixture(true)
  const client = await open(t, f, 'LEFT', { cols: 2 })
  const { promise, resolve: release } = Promise.withResolvers<void>()
  f.controls.attachGate = promise
  client.resize(40, 6)
  await tick()
  assert.deepEqual(f.attached, ['t1', 't2'])
  client.resize(2, 6)
  release()
  await settle()
  assert(
    f.sent.some((frame) => frame.channel === 2 && frame.kind === 2),
    'a pane hidden again detaches its late stream',
  )
  client.resize(40, 6)
  await settle()
  assert.deepEqual(f.attached, ['t1', 't2', 't2'])
  paint(f.streams[2]!, 'RIGHT AGAIN' + FIRST_PAINT)
  await settle()
  assert.equal((await shownContent(client))?.[1]?.lines[0]?.trim(), 'RIGHT AGAIN')
  assert.equal(f.failures.length, 0)
})

test('failed resize attachments close the view without an unhandled asynchronous rejection', async (t) => {
  const f = fixture(true)
  const client = await open(t, f, 'LEFT', { cols: 2 })
  const closed = new Promise<number>((resolve) =>
    client.exit.subscribe((exit) => resolve(exit.exitCode)),
  )
  f.controls.failAttach = true
  client.resize(40, 6)
  assert.equal(await closed, 1)
  await tick()
  assert(f.sent.some((frame) => frame.channel === 1 && frame.kind === 2))
})

test('floating panes share paint order with mouse, context targets and connection-local visible scans', async (t) => {
  const f = fixture(true),
    root = f.document.spaces[0]!.tabs[0]!.root
  f.terminal.cwd = '/tmp/base'
  f.terminals.push({ ...f.terminal, address: 't3', pid: 125, cwd: '/tmp/floating' })
  root.floating = [{ id: 'floating', edge: 'bottom', content: { terminal: 't3' } }]
  const modes = '\x1b[?1000h\x1b[?1006h'
  const client = await open(t, f, [
    modes + 'BASE0\r\nBASE1\r\nBASE2\r\nBASE3\r\nBASE4\r\nBASE5',
    modes + 'OTHER',
    modes + '\x1b]8;;file:///tmp/floating/report.pdf\x1b\\FLOAT.pdf\x1b]8;;\x1b\\',
  ])
  const seen = watch(client),
    cell = (column: number, row: number) => seen.grid!.cells[row * seen.grid!.width + column]!
  const frame = await client.completionFence()
  assert(frame?.layout)
  assert.equal(cell(10, 1).symbol, '│', 'exposed divider stays visible')
  assert.equal(cell(10, 4).symbol.trim(), '', 'floating paint occludes the divider')
  assert(!seen.grid!.cursor?.visible, 'the covered cursor stays hidden')
  const target = client.paneContext({
    column: 10,
    row: 4,
    cols: 20,
    rows: 6,
    layout: frame.layout,
  })
  assert.equal(target?.paneId, 'floating')
  assert.equal(client.workingDirectory(target), '/tmp/floating')
  assert.equal(client.workingDirectory(), '/tmp/base', 'reading a pane leaves focus unchanged')
  assert.equal(client.workingDirectory({ paneId: 'floating', bootId: 'stale' }), undefined)
  const content = await shownContent(client),
    base = content!.find((pane) => pane.id === 'pane')!,
    floating = content!.find((pane) => pane.id === 'floating')!
  assert.equal(base.cwd, '/tmp/base')
  assert.equal(floating.cwd, '/tmp/floating')
  assert.deepEqual(base.lines, ['BASE0', 'BASE1', 'BASE2', '', '', ''])
  assert.equal(base.links.length, 0)
  assert.equal(floating.links[0]?.url, 'file:///tmp/floating/report.pdf')
  await enter(client, '\x1b[<0;11;5M\x1b[<0;11;5m')
  assert(typed(f).length > 0)
  assert(
    typed(f).every(([channel]) => channel === 3),
    'a click on the covered divider reaches only the floating pane',
  )
  paint(f.streams[0]!, '\x1b[?1000l')
  await settle()
  await enter(client, '\x1b[<0;3;2M', '\x1b[<32;6;5M')
  assert.equal(cell(2, 2).modifier & SELECTED, SELECTED, 'its own exposed cells are selected')
  assert.equal(cell(2, 3).modifier & SELECTED, 0, 'the floating pane is not')
  await enter(client, '\x1b[<0;6;5m')
  assert.match(copied(seen), /BASE2/u)
  assert.doesNotMatch(copied(seen), /BASE3|BASE4|FLOAT/u)
})

test('a fully covered pane cannot be read and unsupported floating blocks absorb input', async (t) => {
  const f = fixture(true),
    root = f.document.spaces[0]!.tabs[0]!.root
  root.children!.splice(1)
  root.floating = [
    { id: 'floating', edge: 'left', content: { terminal: 't2' } },
    { id: 'mod', edge: 'right', content: { mod: 'files' } },
  ]
  f.terminal.status.state = 'idle'
  f.terminal.turn = 1
  const client = await open(t, f, ['UNSEEN RESULT', 'FLOAT'])
  const frame = await client.completionFence()
  assert.equal(frame?.panes.find((pane) => pane.id === 'pane')?.completion, undefined)
  await client.acknowledgeCompletion?.('pane', { bootId: 'core', sequence: 1 })
  assert.equal(
    f.terminal.labels['herdr.seen'],
    undefined,
    'a covered completed pane remains unread',
  )
  assert.deepEqual(
    (await shownContent(client))?.map((pane) => pane.id),
    ['floating'],
  )
  assert(frame?.layout)
  assert.equal(
    client.paneContext({ column: 15, row: 2, cols: 20, rows: 6, layout: frame.layout })?.paneId,
    'mod',
  )
  await enter(client, '\x1b[<0;16;3M\x1b[<0;16;3m')
  assert.deepEqual(typed(f), [])
})

test('a wide character crossing an overlay edge never covers or copies through the top pane', async (t) => {
  const f = fixture(true),
    root = f.document.spaces[0]!.tabs[0]!.root
  root.children!.splice(1)
  root.floating = [{ id: 'floating', edge: 'right', content: { terminal: 't2' } }]
  const client = await open(t, f, ['123456789中', 'FLOAT'])
  const seen = watch(client)
  await client.completionFence()
  assert.equal(seen.grid!.cells[10]!.symbol, 'F')
  assert.equal(
    (await shownContent(client))?.find((pane) => pane.id === 'pane')?.lines[0],
    '123456789',
  )
  await enter(client, '\x1b[<0;1;1M', '\x1b[<32;10;1M', '\x1b[<0;10;1m')
  assert.equal(copied(seen), '123456789')
})

test('a delayed older document cannot remove a window already restored by a newer pane action', async (t) => {
  const f = fixture(),
    spaces = structuredClone(f.document.spaces)
  const client = await open(t, f, 'READY')
  const exits = collect(client.exit)
  const snapshot = f.layout.snapshot.bind(f.layout)
  const { promise: gate, resolve: release } = Promise.withResolvers<void>()
  const { promise: captured, resolve: observed } = Promise.withResolvers<void>()
  f.layout.snapshot = async () => {
    const state = await snapshot()
    if (state.documentVersion === 2) {
      observed()
      await gate
    }
    return state
  }
  f.document.spaces = []
  f.controls.documentVersion = 2
  const delayed = f.event('doc', {})
  await captured
  f.document.spaces = spaces
  f.controls.documentVersion = 3
  await client.paneAction({ bootId: 'core', paneId: 'pane', name: '' }, { action: 'zoom' })
  release()
  await delayed
  assert.deepEqual(
    exits,
    [],
    'the obsolete missing-window snapshot must not close the restored view',
  )
  assert.equal(shownTab(client)?.id, 'tab')
  await f.event('title', { title: 'Current title' })
  assert.equal(
    shownTab(client)?.panes[0]?.terminalTitle,
    'Current title',
    'same-document live metadata keeps updating',
  )
})

test("a core pane keeps its last column for herdr's scrollbar, drawn while there is history", async (t) => {
  const f = fixture()
  const client = await open(t, f)
  const seen = watch(client),
    asked = () =>
      f.sent
        .filter((frame) => frame.kind === 3)
        .at(-1)!
        .data.readUInt16LE(0),
    bar = () =>
      seen
        .grid!.cells.filter((_, index) => index % 20 === 19)
        .map((cell) => cell.symbol)
        .join('')
  f.stream.receive({ kind: 'resize', cols: 19, rows: 6 })
  paint(f.stream, '0123456789012345678')
  await tick()
  assert.deepEqual(gridColumns(seen.grid!, 18)[0], '8 ', 'no bar without history')

  paint(f.stream, '\r\nline'.repeat(17))
  await tick()
  // Six rows of twenty-three: a two-row thumb, at the bottom of the focused pane's track.
  assert.equal(bar(), '▕▕▕▕▐▐')
  for (let step = 0; step < 8; step++) client.write('\x1b[<64;5;3M')
  await settle()
  assert.equal(bar(), '▐▐▕▕▕▕', 'the top, and no further')
  assert.equal(gridColumns(seen.grid!, 0, 19)[0], '0123456789012345678')
  // A press on the track below the thumb moves it there.
  client.write('\x1b[<0;20;6M\x1b[<0;20;6m')
  await settle()
  assert.equal(bar(), '▕▕▕▕▐▐')

  paint(f.stream, '\x1b[?1049h')
  await tick()
  assert.equal(asked(), 20, 'the alternate screen has the whole pane')
  f.stream.receive({ kind: 'resize', cols: 20, rows: 6 })
  paint(f.stream, '\x1b[H01234567890123456789')
  await tick()
  assert.equal(gridColumns(seen.grid!)[0], '01234567890123456789')
})

test('core first paint waits for its trailing native marker and preserves the native grid', async (t) => {
  const f = fixture()
  let ready = false
  const opening = start(t, f).then((client) => {
    ready = true
    return client
  })
  await tick()
  paint(f.stream, '\x1b[2J\x1b[HABCDEFGHIJKLMNOPQRSTUVWXYZ\r\nsecond row')
  await settle()
  assert.equal(ready, false, 'a partial DATA chunk cannot expose an incomplete initial screen')
  paint(f.stream, FIRST_PAINT)
  const client = await opening
  const seen = watch(client)
  await tick()
  const content = await shownContent(client)
  assert.equal(content?.[0]?.lines[0], 'ABCDEFGHIJKLMNOPQRST')
  assert.equal(
    content?.[0]?.lines[1],
    'second row',
    'native 80-column paint is not parsed as the 20-column card',
  )
  assert.equal(seen.text.split('\n')[1], 'second row')
  assert.equal(f.failures.length, 0)
})

test('Core turns drive seen labels even when output lags or skips status reports', async (t) => {
  const f = fixture()
  const client = await open(t, f)
  const turn = async () => (await client.completionFence())?.panes[0]?.completion
  assert.equal((await turn())?.sequence, 0)
  await f.event('status', { status: { state: 'blocked' } })
  await f.event('turn', { turn: 1 })
  assert.equal(shownTab(client)?.panes[0]?.completion, undefined)
  await client.acknowledgeCompletion!('pane', (await turn())!)
  assert.equal(f.terminal.labels['herdr.seen'], '1')
  await f.event('labels', { labels: { 'herdr.seen': '1' } })
  assert.equal(await turn(), undefined)
  assert.equal(shownTab(client)?.status, 'attention')
  await f.event('status', { status: { state: 'idle' } })
  assert.equal(shownTab(client)?.status, 'idle')
  const statuses: string[] = []
  client.metadata.subscribe(({ status }) => statuses.push(status))
  await f.event('status', { status: { state: 'working' } })
  await f.event('status', { status: { state: 'idle' } })
  await f.event('turn', { turn: 3 })
  assert.deepEqual(statuses.slice(-2), ['working', 'done'])
  await client.acknowledgeCompletion!('pane', { bootId: 'core', sequence: 2 })
  assert.equal(f.terminal.labels['herdr.seen'], '1')
  await client.acknowledgeCompletion!('pane', (await turn())!)
  assert.equal(f.terminal.labels['herdr.seen'], '3')
  await f.event('labels', { labels: { 'herdr.seen': '3' } })
  assert.equal(shownTab(client)?.status, 'idle')
})

test('core live OSC 8 retains Unicode file paths and concealed cells remain masked', async (t) => {
  const f = fixture()
  const client = await open(t, f, '', { cols: 40 })
  paint(
    f.stream,
    '\x1b[H\x1b]8;;file:///tmp/扫描 文件.txt\x1b\\report\x1b]8;;\x1b\\\r\n\x1b[8mCONCEALED\x1b[0m',
  )
  await settle()
  const content = await shownContent(client)
  assert.equal(
    content?.[0]?.links[0]?.url,
    'file:///tmp/%E6%89%AB%E6%8F%8F%20%E6%96%87%E4%BB%B6.txt',
  )
  assert.equal(content?.[0]?.links[0]?.label, 'report')
  assert(!content?.[0]?.lines.some((line) => line.includes('CONCEALED')))
  assert.equal(coreHyperlink('https://example.test/a b'), 'https://example.test/a%20b')
  assert.equal(coreHyperlink('file:///tmp/a\nb'), undefined)
})

test('core scans recover native soft wraps without removing real filename spaces or hard newlines', async (t) => {
  const f = fixture()
  f.terminal.cols = 20
  f.terminal.rows = 8
  const path = '/tmp/' + 'a'.repeat(14) + ' file.png'
  const client = await open(t, f, '\x1b[32m' + path + '\x1b[0m\r\nHARD_ONE\r\nHARD_TWO', {
    rows: 8,
  })
  const content = await shownContent(client)
  assert.equal(content?.[0]?.lines[0], path, 'space at the wrap boundary is part of the filename')
  assert((await askedPaths(content!)).includes(path))
  assert.deepEqual(content?.[0]?.lines.slice(1, 3), ['HARD_ONE', 'HARD_TWO'])
})

test('Core drag selection preserves spaces across soft wraps and trims logical line endings', async (t) => {
  for (const [data, from, to, expected] of [
    ['abc  def', '1;1', '3;2', 'abc  def'],
    ['ab   c   de', '1;1', '1;3', 'ab   c   de'],
    ['abc    ', '1;1', '2;2', 'abc'],
    ['abc\u00a0', '1;1', '4;1', 'abc\u00a0'],
    ['abc  de  \r\nXYZ  ', '5;3', '1;1', 'abc  de\nXYZ'],
  ] as const) {
    const f = fixture()
    Object.assign(f.terminal, { cols: 5, rows: 4 })
    const client = await open(t, f, data, { cols: 5, rows: 4 })
    const seen = watch(client)
    await client.completionFence()
    await enter(client, `\x1b[<0;${from}M`, `\x1b[<32;${to}M`, `\x1b[<0;${to}m`)
    assert.equal(copied(seen), expected)
  }
})

/** A three-row window scrolled one step into its history. */
async function scrolled(t: TestContext) {
  const f = fixture()
  Object.assign(f.terminal, { cols: 20, rows: 3 })
  const client = await open(t, f, 'line1\r\nline2\r\nline3\r\nline4\r\nline5\r\nline6', {
    rows: 3,
  })
  const seen = watch(client)
  const lines = async () => (await shownContent(client))?.[0]?.lines
  await client.completionFence()
  const bottom = await lines()
  client.write('\x1b[<64;1;1M')
  await settle()
  const history = await lines()
  assert.notDeepEqual(history, bottom)
  return { f, client, seen, lines, bottom, history }
}

test('Core hover reaches only a program that asked for it, without scrolling or repainting', async (t) => {
  const { f, client, seen, lines, history } = await scrolled(t)
  assert.deepEqual(seen.mouse, [], 'a shell does not take the mouse')
  for (const [mode, input] of [
    [1002, []],
    [1003, [[1, '\x1b[<35;2;2M']]],
  ] as const) {
    paint(f.stream, `\x1b[?${mode}h\x1b[?1006h`)
    await settle()
    const painted = seen.paints
    client.write('\x1b[<35;2;2M')
    await settle()
    assert.deepEqual(typed(f), input)
    assert.deepEqual(await lines(), history)
    assert.equal(seen.paints, painted)
    assert.deepEqual(seen.mouse, [{ x: 0, y: 0, width: 20, height: 3, reports: true }])
  }
})

test('a sideways wheel step leaves a scrolled Core pane where it is', async (t) => {
  const { f, client, lines, history } = await scrolled(t)
  const before = f.sent.length
  client.write('\x1b[<66;1;1M\x1b[<67;1;1M')
  await settle()
  assert.deepEqual(await lines(), history)
  assert.equal(f.sent.length, before)
})

test('Core typing and paste return to the bottom without waiting for program output', async (t) => {
  for (const [input, text] of [
    ['x', 'x'],
    ['\x1b[200~hello\x1b[201~', 'hello'],
  ] as const) {
    const { f, client, seen, lines, bottom } = await scrolled(t)
    const before = seen.paints
    client.write(input)
    await settle()
    assert(seen.paints > before)
    assert.deepEqual(await lines(), bottom)
    assert.deepEqual(typed(f), [[1, text]])
    const settled = seen.paints
    client.write('y')
    await settle()
    assert.equal(seen.paints, settled, 'input at the bottom adds no repaint')
  }
})

test('a pane rings and notifies through its window, with the text a program asked to show', async (t) => {
  const f = fixture()
  const client = await open(t, f)
  const bells = collect(client.bells),
    notices = collect(client.notifications)
  paint(f.stream, '\x07\x1b]777;notify;Build;done\u202e\tok\x07')
  await settle()
  assert.deepEqual(bells, ['pane'])
  assert.deepEqual(
    notices.map((notice) => [notice.kind, notice.origin, notice.title, notice.body, notice.paneId]),
    [['custom', 'program', 'Tab', 'Build — done ok', 'pane']],
  )
})

test('progress reports reach the window metadata and pointer requests reach the mouse areas', async (t) => {
  const f = fixture()
  const client = await open(t, f)
  let metadata: WindowMetadata | undefined,
    mouse: readonly MouseArea[] = []
  client.metadata.subscribe((value) => (metadata = value))
  client.screen.subscribe(({ mouse: areas }) => (mouse = areas))
  paint(f.stream, '\x1b]9;4;1;40\x07\x1b]22;pointer\x07x')
  await settle()
  assert.deepEqual(metadata?.progress, { state: 'normal', value: 40 })
  assert.deepEqual(
    mouse.map((area) => area.pointer),
    ['pointer'],
  )
  paint(f.stream, '\x1b]22;default\x07z')
  await settle()
  assert.deepEqual(
    mouse.map((area) => area.pointer),
    ['default'],
    'the arrow a program asks for is not the terminal’s own text pointer',
  )
  paint(f.stream, '\x1b]9;4;0\x07\x1b]22;\x07y')
  await settle()
  assert.equal(metadata?.progress, undefined)
  assert.deepEqual(mouse, [], 'a reset pointer and no mouse tracking leave no area')
})

test('a synchronized update is painted when it ends, or after the limit when it never does', async (t) => {
  const f = fixture()
  const client = await open(t, f, '', { syncTimeoutMs: 50 })
  const seen = watch(client)
  await tick()
  const before = seen.paints
  paint(f.stream, '\x1b[?2026hHALF')
  await settle()
  assert.equal(seen.paints, before, 'nothing is painted in the middle of an update')
  paint(f.stream, '-DONE\x1b[?2026l')
  await settle()
  assert.match(seen.text, /HALF-DONE/u)
  const done = seen.paints
  paint(f.stream, '\x1b[?2026h STUCK')
  await settle()
  assert.equal(seen.paints, done)
  await sleep(80)
  assert.match(seen.text, /STUCK/u, 'an update that never ends is shown after the limit')
})

test('a pane whose stream ended mid-update does not stop the hold for the others', async (t) => {
  const f = fixture(true)
  const client = await open(t, f, ['PANE0', 'PANE1'], { cols: 40, syncTimeoutMs: 50 })
  const seen = watch(client)
  // The second pane's program stops in the middle of an update and its stream ends.
  paint(f.streams[1]!, '\x1b[?2026hSTUCK')
  f.streams[1]!.receive({ kind: 'close', reason: { reason: 'disconnected' } })
  await sleep(80)
  const before = seen.paints
  paint(f.streams[0]!, '\x1b[?2026hHALF')
  await settle()
  assert.equal(seen.paints, before, 'a live pane in the middle of an update is still held')
  paint(f.streams[0]!, '-DONE\x1b[?2026l')
  await settle()
  assert.match(seen.text, /HALF-DONE/u)
})

test('a pane attached after the window opened replays its first paint without ringing or copying', async (t) => {
  const f = fixture()
  const client = await open(t, f)
  const bells = collect(client.bells),
    notices = collect(client.notifications),
    copies = collect(client.copies)
  await f.event('restarted', { ...f.terminal, pid: 999, reason: null })
  await tick()
  const replay = '\x07\x1b]52;c;UkVQTEFZ\x07\x1b]9;replayed\x07'
  paint(f.streams[1]!, `${replay}SCREEN${FIRST_PAINT}`)
  await settle()
  assert.deepEqual([bells, copies, notices.filter((n) => n.origin === 'program')], [[], [], []])
  paint(f.streams[1]!, '\x07\x1b]52;c;TElWRQ==\x07')
  await settle()
  assert.deepEqual(
    [bells, copies],
    [['pane'], ['TElWRQ==']],
    'live output after the first paint acts',
  )
})

test('a background a program sets fills its pane and the window around the grid', async (t) => {
  const f = fixture()
  const client = await open(t, f)
  const seen = watch(client)
  paint(f.stream, '\x1b]11;#1e2a44\x07x')
  await settle()
  const grid = seen.grid!
  assert.equal(grid.background, 0x1e2a44, 'the margins around the grid follow')
  // The pane keeps its last column for the scrollbar; with no history it is empty.
  assert.equal(grid.cells[grid.width - 1]!.bg, 0x2000000 | 0x1e2a44)
  assert.equal(grid.cells[(grid.height - 1) * grid.width + 3]!.bg, 0x2000000 | 0x1e2a44)
  paint(f.stream, '\x1b]111\x07y')
  await settle()
  assert.equal(seen.grid!.background, undefined)
  assert.equal(seen.grid!.cells[seen.grid!.width - 1]!.bg, 0)
})

test('a window shows its error first, then its furthest percentage, then progress without one', () => {
  assert.equal(windowProgress([undefined]), undefined)
  assert.deepEqual(
    windowProgress([
      { state: 'indeterminate', value: null },
      { state: 'normal', value: 30 },
      { state: 'normal', value: 70 },
    ]),
    { state: 'normal', value: 70 },
  )
  assert.deepEqual(
    windowProgress([
      { state: 'normal', value: 90 },
      { state: 'error', value: 10 },
    ]),
    { state: 'error', value: 10 },
  )
})

test('a focus pane action makes the named pane the focused one', async (t) => {
  const f = fixture(true)
  const client = await open(t, f, ['PANE0', 'PANE1'], { cols: 40 })
  const focused: (string | undefined)[] = []
  client.paneFocus.subscribe((paneId) => focused.push(paneId))
  const bootId = client.completionSnapshot()!.state.bootId
  await client.paneAction({ bootId, paneId: 'second', name: '' }, { action: 'focus' })
  assert.equal(focused.at(-1), 'second')
  await client.paneAction({ bootId, paneId: 'pane', name: '' }, { action: 'focus' })
  assert.equal(focused.at(-1), 'pane')
  await assert.rejects(
    client.paneAction({ bootId: 'another', paneId: 'second', name: '' }, { action: 'focus' }),
    /Pane changed/u,
  )
})

test('the pane a split makes gets the keyboard, though its event arrives first', async (t) => {
  const f = fixture(true)
  const client = await open(t, f, ['PANE0', 'PANE1'], { cols: 60 })
  let focused: string | undefined
  client.paneFocus.subscribe((paneId) => (focused = paneId))
  const bootId = client.completionSnapshot()!.state.bootId
  t.mock.method(f.layout, 'paneAction', async () => {
    f.terminals.push({ ...f.terminal, address: 't3', pid: 125 })
    f.document.spaces[0]!.tabs[0]!.root.children!.push({
      id: 'third',
      type: 'block',
      content: { terminal: 't3' },
    })
    f.controls.documentVersion++
    await f.event('doc', {})
    return f.layout.snapshot()
  })
  await client.paneAction({ bootId, paneId: 'second', name: '' }, { action: 'split-right' })
  assert.equal(focused, 'third')
})

test('an engine that traps while freeing does not stop the client from finishing', async (t) => {
  const f = fixture()
  const client = await open(t, f)
  const free = GhosttyTerminal.prototype.free
  t.after(() => {
    GhosttyTerminal.prototype.free = free
  })
  GhosttyTerminal.prototype.free = () => {
    throw new Error('engine trap')
  }
  assert.doesNotThrow(() => client.kill())
})

test('split-right focus survives a delayed doc refresh without losing the new pane', async (t) => {
  const f = fixture(true)
  const client = await open(t, f, ['PANE0', 'PANE1'], { cols: 60 })
  const focused: (string | undefined)[] = []
  client.paneFocus.subscribe((paneId) => focused.push(paneId))
  const { promise: gate, resolve: release } = Promise.withResolvers<void>()
  const { promise: entered, resolve: started } = Promise.withResolvers<void>()
  const call = f.rpc.call.bind(f.rpc)
  f.rpc.call = async (method: string, params = {}) => {
    if (method === 'terminal.get' && params.terminal === 'missing') {
      started()
      await gate
      return { ...structuredClone(f.terminal), address: 'missing' } as never
    }
    return call(method, params)
  }
  try {
    const children = f.document.spaces[0]!.tabs[0]!.root.children!
    children.push({ id: 'ghost', type: 'block', content: { terminal: 'missing' } })
    f.controls.documentVersion = 2
    const delayed = f.event('doc', {})
    await entered
    children.pop()
    f.controls.documentVersion = 3
    t.mock.method(f.layout, 'paneAction', async () => {
      f.terminals.push({ ...f.terminal, address: 't3', pid: 125 })
      children.push({ id: 'third', type: 'block', content: { terminal: 't3' } })
      f.controls.documentVersion = 4
      return f.layout.snapshot(f.terminals)
    })
    const bootId = client.completionSnapshot()!.state.bootId
    await client.paneAction({ bootId, paneId: 'second', name: '' }, { action: 'split-right' })
    await client.completionFence()
    assert.equal(focused.at(-1), 'third')
    release()
    await delayed
    await client.completionFence()
    assert.equal(focused.at(-1), 'third')
    assert.equal(
      shownTab(client)?.panes.find((pane) => pane.active)?.id,
      'third',
      'delayed older doc refresh cannot clobber split-right focus',
    )
  } finally {
    release()
  }
})

test('zoom and set_split_ratio serialize without deadlocking delayed doc refresh and 409 keeps client open', async (t) => {
  const f = fixture(true)
  const client = await open(t, f, ['LEFT', 'RIGHT'], { cols: 40 })
  const exits = collect(client.exit)
  const { promise: gate, resolve: release } = Promise.withResolvers<void>()
  const { promise: entered, resolve: started } = Promise.withResolvers<void>()
  const call = f.rpc.call.bind(f.rpc)
  f.rpc.call = async (method: string, params = {}) => {
    if (method === 'terminal.get' && params.terminal === 'missing') {
      started()
      await gate
      return { ...structuredClone(f.terminal), address: 'missing' } as never
    }
    return call(method, params)
  }
  try {
    const children = f.document.spaces[0]!.tabs[0]!.root.children!
    children.push({ id: 'ghost', type: 'block', content: { terminal: 'missing' } })
    f.controls.documentVersion = 2
    const delayed = f.event('doc', {})
    await entered
    children.pop()
    f.controls.documentVersion = 3
    const bootId = client.completionSnapshot()!.state.bootId
    // Drag the split divider while concurrently toggling zoom — neither blocks on delayed doc.
    client.write('\x1b[<0;20;2M\x1b[<32;15;2M\x1b[<0;15;2m')
    const zooming = client.paneAction({ bootId, paneId: 'pane', name: '' }, { action: 'zoom' })
    await Promise.all([zooming, client.completionFence()])
    assert.deepEqual(
      (await shownContent(client))?.map((pane) => pane.id),
      ['pane'],
      'zoom commits while delayed doc refresh is still blocked in Phase A',
    )
    // Rejecting zoom with 409 inside commitQueue must reject only paneAction without closing the client.
    let authChecks = 0
    await assert.rejects(
      client.paneAction(
        { bootId, paneId: 'pane', name: '' },
        { action: 'zoom' },
        () => ++authChecks === 1,
      ),
      /Pane changed/u,
    )
    assert.equal(authChecks, 2, '409 was thrown from inside commitQueue')
    assert.deepEqual(exits, [], '409 zoom rejection must not close the client')
    await client.paneAction({ bootId, paneId: 'pane', name: '' }, { action: 'zoom' })
    paint(f.streams.at(-1)!, 'RIGHT2' + FIRST_PAINT)
    release()
    await delayed
    await client.completionFence()
    assert.deepEqual(exits, [])
    assert.deepEqual(
      (await shownContent(client))?.map((pane) => pane.id),
      ['pane', 'second'],
    )
  } finally {
    release()
  }
})

test('restarted event queues behind an in-flight stream.onClose refresh before replacing the pane', async (t) => {
  const f = fixture()
  const client = await open(t, f, 'BEFORE')
  const snapshot = f.layout.snapshot.bind(f.layout)
  const { promise: gate, resolve: release } = Promise.withResolvers<void>()
  const { promise: entered, resolve: started } = Promise.withResolvers<void>()
  let gated = true
  f.layout.snapshot = async (terminals) => {
    if (gated) {
      gated = false
      started()
      await gate
    }
    return snapshot(terminals)
  }
  try {
    f.stream.receive({ kind: 'close', reason: { reason: 'signaled', signal: 9 } })
    await entered
    const restarted = f.event('restarted', {
      ...structuredClone(f.terminal),
      pid: 999,
      reason: null,
    })
    await tick()
    assert.deepEqual(
      f.attached,
      ['t1'],
      'restarted waits behind stream.onClose on refreshQueue before attaching',
    )
    release()
    await restarted
    assert.deepEqual(f.attached, ['t1', 't1'])
    paint(f.streams[1]!, 'RECOVERED' + FIRST_PAINT)
    await client.completionFence()
    assert.equal((await shownContent(client))?.[0]?.lines[0]?.trim(), 'RECOVERED')
    assert.deepEqual(f.failures, [])
  } finally {
    release()
  }
})

test('recordChange uses copy-on-write terminals and orders size resizes onto parseQueue', async (t) => {
  const f = fixture()
  Object.assign(f.terminal, { cols: 20, rows: 6 })
  const client = await open(t, f, 'INIT', { cols: 20, rows: 6 })
  const snapshot = f.layout.snapshot.bind(f.layout)
  const { promise: gate, resolve: release } = Promise.withResolvers<void>()
  const { promise: entered, resolve: started } = Promise.withResolvers<void>()
  let captured: readonly Record<string, unknown>[] | undefined
  let capturedTitle: unknown
  f.layout.snapshot = async (terminals) => {
    if (!captured && terminals) {
      captured = terminals
      capturedTitle = terminals[0]?.title
      started()
      await gate
    }
    return snapshot(terminals)
  }
  const ops: string[] = []
  const origWrite = GhosttyTerminal.prototype.write
  const origResize = GhosttyTerminal.prototype.resize
  t.after(() => {
    GhosttyTerminal.prototype.write = origWrite
    GhosttyTerminal.prototype.resize = origResize
  })
  try {
    const docRefresh = f.event('doc', {})
    await entered
    await f.event('title', { title: 'CoW Title' })
    assert.equal(
      captured?.[0]?.title,
      capturedTitle,
      'recordChange clones terminals instead of mutating prior snapshots in place',
    )
    assert.equal(shownTab(client)?.panes[0]?.terminalTitle, 'CoW Title')
    release()
    await docRefresh
    GhosttyTerminal.prototype.write = function (data) {
      ops.push('write')
      return origWrite.call(this, data)
    }
    GhosttyTerminal.prototype.resize = function (cols, rows) {
      ops.push(`resize:${cols}x${rows}`)
      return origResize.call(this, cols, rows)
    }
    paint(f.stream, 'BEFORE_RESIZE')
    await Promise.resolve()
    await f.event('size', { cols: 12, rows: 5 })
    paint(f.stream, 'AFTER_RESIZE')
    await client.completionFence()
    assert.deepEqual(ops, ['write', 'resize:12x5', 'write'])
  } finally {
    release()
  }
})

test('completionSnapshot revision stays stable across pure PTY repaints while HerdrInputRouter focus settles', async (t) => {
  const f = fixture(true)
  const client = await open(t, f, ['LEFT', 'RIGHT'], { cols: 40 })
  await client.completionFence()
  const before = client.completionSnapshot()!.state.revision
  paint(f.streams[0]!, '\r\nMORE_LEFT')
  paint(f.streams[1]!, '\r\nMORE_RIGHT')
  await client.completionFence()
  assert.equal(
    client.completionSnapshot()!.state.revision,
    before,
    'pure PTY repaints do not increment completionSnapshot revision',
  )
  // Click the right pane via HerdrInputRouter and type into it.
  await enter(client, '\x1b[<0;25;2M\x1b[<0;25;2m', 'a')
  const afterFocus = client.completionSnapshot()!.state.revision
  assert.equal(afterFocus, before + 1)
  assert.deepEqual(typed(f), [[2, 'a']])
  // Pure repaint after focus settles keeps revision stable.
  paint(f.streams[1]!, '\r\nSTABLE')
  await client.completionFence()
  assert.equal(client.completionSnapshot()!.state.revision, afterFocus)
  // External focus back to left pane must take effect, proving PendingFocus settled.
  const bootId = client.completionSnapshot()!.state.bootId
  await client.paneAction({ bootId, paneId: 'pane', name: '' }, { action: 'focus' })
  await client.completionFence()
  await enter(client, 'b')
  assert.deepEqual(typed(f), [
    [2, 'a'],
    [1, 'b'],
  ])
})

test('kill() during an in-flight attachPane closes the late stream cleanly', async (t) => {
  const f = fixture(true)
  const client = await open(t, f, 'LEFT', { cols: 2 })
  const exits = collect(client.exit)
  const snapshots = collect(client.snapshots)
  const { promise: gate, resolve: release } = Promise.withResolvers<void>()
  f.controls.attachGate = gate
  client.resize(40, 6)
  await tick()
  assert.deepEqual(f.attached, ['t1', 't2'])
  const snapshotsBeforeKill = snapshots.length
  client.kill()
  release()
  await settle()
  assert(
    f.sent.some((frame) => frame.channel === 2 && frame.kind === 2),
    'late stream attached after kill() is closed immediately',
  )
  assert.deepEqual(exits, [{ exitCode: 0 }])
  assert.equal(snapshots.length, snapshotsBeforeKill, 'no post-close commits run after kill()')
  assert.deepEqual(f.failures, [])
})
