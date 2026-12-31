import test from 'node:test'
import assert from 'node:assert/strict'
import {
  mergeLiveTopology,
  metadataAfterListing,
  newerListings,
  recoveredRuntimes,
  type LiveWindowMetadata,
} from './live-topology.ts'
import type { WindowMetadata } from '../../../../shared/window-metadata.ts'
import type { RuntimeSnapshot } from '../../api/types.ts'

const connection = (): RuntimeSnapshot => ({
  id: 'connection',
  name: 'Connection',
  runtime: 'herdr',
  status: 'online',
  readAt: 2,
  revision: 1,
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

test('live metadata overlays every poll until it is released', () => {
  const polled = [connection()]
  assert.equal(mergeLiveTopology(polled, new Map()), polled)
  const live = new Map([['window', metadata('idle')]])
  // A poll that began earlier may land after the push.
  for (const listing of [polled, [connection()]]) {
    const window = mergeLiveTopology(listing, live)[0]!.spaces[0]!.terminals[0]!
    assert.equal(window.status, 'idle')
    assert.equal(window.panes[0]?.terminalTitle, 'Live title')
  }
  assert.equal(polled[0]!.spaces[0]!.terminals[0]!.status, 'done', 'the poll itself is untouched')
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
  assert.deepEqual(
    mergeLiveTopology([connection()], stale)[0]!.spaces[0]!.terminals,
    [],
    'an older listing resurrected the closed window',
  )
  const offline = { ...connection(), status: 'offline' as const, error: 'Connection lost' }
  const hidden = metadataAfterListing(removed, at, [])
  assert.deepEqual(
    mergeLiveTopology([offline], hidden)[0]!.spaces[0]!.terminals,
    [],
    'offline fallback resurrected the closed window',
  )
  const fresh = metadataAfterListing(removed, at, [{ id: 'connection', readAt: 3 }])
  assert.equal(
    fresh.has('window'),
    false,
    'a new authoritative listing must be able to describe a replacement native window',
  )
  assert.equal(mergeLiveTopology([connection()], fresh)[0]!.spaces[0]!.terminals.length, 1)
  assert.equal(
    mergeLiveTopology([connection()], new Map([['other', null]]))[0]!.spaces[0]!.terminals.length,
    1,
  )
})

test('a runtime counts as recovered only when its listing returns online', () => {
  const online = connection(),
    offline = { ...connection(), status: 'offline' as const, error: 'Connection lost' },
    first = { ...connection(), revision: 0 }
  const recovered = (held: RuntimeSnapshot[], listing: RuntimeSnapshot) => [
    ...recoveredRuntimes(held, [listing]),
  ]
  assert.deepEqual(recovered([online], { ...online, revision: 2 }), [], 'still online')
  assert.deepEqual(recovered([offline], online), ['connection'], 'back online')
  assert.deepEqual(recovered([first], online), ['connection'], 'first listing on a new stream')
  assert.deepEqual(recovered([online], { ...connection(), id: 'other' }), [], 'not known before')
})

test('of a push and a request that overtook each other, the later read wins', () => {
  const held = [connection()]
  assert.deepEqual(newerListings(held, [{ ...connection(), revision: 0 }]), [])
  assert.equal(newerListings(held, [{ ...connection(), revision: 2 }]).length, 1)
  assert.equal(newerListings(held, [{ ...connection(), id: 'other', revision: 0 }]).length, 1)
})
