import test from 'node:test'
import assert from 'node:assert/strict'
import { computed, ref } from 'vue'
import {
  mergeLiveTopology,
  metadataAfterListing,
  newerListings,
  windowIsClosed,
  type LiveWindowMetadata,
} from './live-topology.ts'
import { canvasIndicators, windowVisualState } from './canvas-status.ts'
import { overviewTopology } from '../canvas/overview.ts'
import type { WindowMetadata } from '../../../../shared/window-metadata.ts'
import type { RuntimeSnapshot } from '../../api/types.ts'

const connection = (): RuntimeSnapshot => ({
  id: 'connection',
  name: 'Connection',
  runtime: 'herdr',
  status: 'online',
  readAt: 2,
  spaces: [
    {
      id: 'space',
      name: 'Space',
      terminals: [
        {
          id: 'window',
          name: 'Tab',
          status: 'done',
          panes: [
            { id: 'pane', name: '1', status: 'done', active: true, terminalTitle: 'Old title' },
          ],
        },
      ],
    },
  ],
})
const metadata = (status: WindowMetadata['status']): WindowMetadata => ({
  id: 'window',
  name: 'Tab',
  status,
  panes: [{ id: 'pane', name: '1', active: true, status, terminalTitle: 'Live title' }],
})

test('closed presentation requires native removal or a successful connection snapshot without that identity', () => {
  assert.equal(windowIsClosed(connection(), 'window'), false)
  assert.equal(windowIsClosed(connection(), 'missing'), true)
  assert.equal(windowIsClosed(undefined, 'window'), false)
  assert.equal(windowIsClosed({ ...connection(), status: 'offline' }, 'missing'), false)
  assert.equal(windowIsClosed({ ...connection(), error: 'Connection lost' }, 'missing'), false)
  assert.equal(
    windowIsClosed(undefined, 'window', null),
    true,
    'confirmed removal remains closed during a later outage',
  )
  assert.equal(
    windowIsClosed(connection(), 'missing', metadata('idle')),
    false,
    'newer live metadata wins over a stale missing snapshot',
  )
  const moved = connection()
  moved.spaces.push({ id: 'elsewhere', name: 'Elsewhere', terminals: moved.spaces[0]!.terminals })
  moved.spaces[0]!.terminals = []
  assert.equal(
    windowIsClosed(moved, 'window'),
    false,
    'moving spaces does not close the native identity',
  )
  const replacement = connection()
  replacement.spaces[0]!.terminals[0]!.id = 'new-id'
  assert.equal(
    windowIsClosed(replacement, 'window'),
    true,
    'a same-name replacement does not adopt the closed reference',
  )
})

test('live metadata updates every listing consumer while another connection holds an older poll', async () => {
  const polled = ref([connection()]),
    live = ref(new Map<string, WindowMetadata>())
  const topology = computed(() => mergeLiveTopology(polled.value, live.value))
  const stale = [connection()]
  let finishSlowSource!: () => void
  const polling = Promise.all([
    Promise.resolve(stale),
    new Promise<void>((resolve) => {
      finishSlowSource = resolve
    }),
  ]).then(([snapshot]) => {
    polled.value = snapshot
  })
  live.value = new Map([['window', metadata('idle')]])
  const verify = () => {
    const current = topology.value[0]!,
      window = current.spaces[0]!.terminals[0]!
    assert.equal(windowVisualState(current, window, true).status, 'idle')
    assert.equal(window.panes[0]?.terminalTitle, 'Live title')
    assert.equal(canvasIndicators([], topology.value).overview?.status, 'idle')
    assert.deepEqual(overviewTopology(topology.value, { statuses: ['done'] }, 'native'), [])
  }
  verify()
  finishSlowSource()
  await polling
  verify()
  assert.equal(
    polled.value[0]!.spaces[0]!.terminals[0]!.status,
    'done',
    'test did not preserve a stale poll',
  )
  live.value = new Map()
  assert.equal(
    topology.value[0]!.spaces[0]!.terminals[0]!.status,
    'done',
    'disconnection did not release the live overlay',
  )
})

test('live metadata never resurrects removed terminals or connections and preserves titles absent from endpoint snapshots', () => {
  const value = metadata('unknown')
  delete value.panes[0]!.terminalTitle
  const live = new Map([['window', value]])
  assert.equal(
    mergeLiveTopology([connection()], live)[0]!.spaces[0]!.terminals[0]!.panes[0]?.terminalTitle,
    'Old title',
  )
  assert.deepEqual(mergeLiveTopology([], live), [])
  const removed = connection()
  removed.spaces[0]!.terminals = []
  assert.deepEqual(mergeLiveTopology([removed], live)[0]!.spaces[0]!.terminals, [])
  const other = { ...connection(), id: 'another-connection' }
  other.spaces[0]!.terminals[0]!.id = 'other'
  assert.equal(mergeLiveTopology([other], live)[0]!.spaces[0]!.terminals[0]!.status, 'done')
})

test('a later listing can refresh fields not pushed by herdr while newer changes and offline connections stay live', () => {
  const old = metadata('done'),
    fresh = metadata('idle')
  const changed = new Map([
    ['window', fresh],
    ['offline', old],
  ])
  assert.equal(
    metadataAfterListing(
      changed,
      new Map([
        ['window', { runtimeId: 'connection', at: 2 }],
        ['offline', { runtimeId: 'offline', at: 2 }],
      ]),
      [{ id: 'connection', readAt: 1 }],
    ).get('window'),
    fresh,
    'a listing read earlier erased newer native metadata',
  )
  const after = metadataAfterListing(
    changed,
    new Map([
      ['window', { runtimeId: 'connection', at: 2 }],
      ['offline', { runtimeId: 'offline', at: 2 }],
    ]),
    [{ id: 'connection', readAt: 3 }],
  )
  assert.equal(after.has('window'), false)
  assert.equal(after.get('offline'), old)
  const refreshed = connection()
  refreshed.spaces[0]!.terminals[0]!.status = 'idle'
  refreshed.spaces[0]!.terminals[0]!.panes[0]!.terminalTitle = 'New API title'
  assert.equal(
    mergeLiveTopology([refreshed], after)[0]!.spaces[0]!.terminals[0]!.panes[0]?.terminalTitle,
    'New API title',
  )
})

test('confirmed window removal wins over earlier and offline listings until a later online one', () => {
  const at = new Map([
    ['window', { runtimeId: 'connection', at: 2 }],
    ['offline', { runtimeId: 'offline', at: 2 }],
  ])
  const removed = new Map<string, LiveWindowMetadata>([['window', null]])
  const stale = metadataAfterListing(removed, at, [{ id: 'connection', readAt: 1 }])
  assert.equal(stale.get('window'), null)
  assert.equal(
    windowIsClosed(connection(), 'window', stale.get('window')),
    true,
    'a stale present snapshot cannot resume a window removed after it was read',
  )
  assert.deepEqual(
    mergeLiveTopology([connection()], stale)[0]!.spaces[0]!.terminals,
    [],
    'an older listing resurrected the closed window',
  )
  const offline = { ...connection(), status: 'offline', error: 'Connection lost' }
  const hidden = metadataAfterListing(removed, at, [])
  assert.deepEqual(
    mergeLiveTopology([offline], hidden)[0]!.spaces[0]!.terminals,
    [],
    'offline fallback resurrected the closed window',
  )
  assert.deepEqual(canvasIndicators([], mergeLiveTopology([connection()], stale)).overview, {
    count: 0,
    status: null,
  })
  const fresh = metadataAfterListing(removed, at, [{ id: 'connection', readAt: 3 }])
  assert.equal(
    fresh.has('window'),
    false,
    'a new authoritative listing must be able to describe a replacement native window',
  )
  assert.equal(
    windowIsClosed(connection(), 'window', fresh.get('window')),
    false,
    'only a poll begun after removal can confirm the identity is present again',
  )
  assert.equal(mergeLiveTopology([connection()], fresh)[0]!.spaces[0]!.terminals.length, 1)
  assert.equal(
    mergeLiveTopology([connection()], new Map([['other', null]]))[0]!.spaces[0]!.terminals.length,
    1,
  )
})

test('of a push and a request that overtook each other, the later read wins', () => {
  const held = [connection()]
  assert.deepEqual(newerListings(held, [{ ...connection(), readAt: 1 }]), [])
  assert.equal(newerListings(held, [{ ...connection(), readAt: 3 }]).length, 1)
  assert.equal(newerListings(held, [{ ...connection(), id: 'other', readAt: 1 }]).length, 1)
})
