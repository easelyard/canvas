import assert from 'node:assert/strict'
import { test } from 'node:test'
import { computed, ref, shallowRef } from 'vue'
import { defaultSettings } from '../../../../shared/settings.ts'
import type { StateEventHandlers, StateSubscription } from '../../api/state-subscription.ts'
import type { Connection, Runtime, RuntimeSnapshot, SharedState } from '../../api/types.ts'
import { newerListings } from '../../utils/workspace/live-topology.ts'
import { createWorkspaceTopology } from './workspace-topology.ts'

function makeState(runtimes: Runtime[], connections: Connection[] = []): SharedState {
  return {
    instanceId: 'inst',
    revision: 1,
    navigationOrder: { connections: [], canvases: [] },
    settings: defaultSettings(),
    allowedTransports: ['local'],
    connections,
    runtimes,
    canvases: [],
    unplacedNotes: [],
    overviewBackground: null,
    workingSetBackground: null,
    windowSizes: {},
    composers: {},
    windowReads: {},
    assets: { revision: 0, count: 0, unread: 0, lastReadAt: 0, unseen: [] },
    automation: { revision: 0, sessions: [], prompts: [], takeovers: [] },
  }
}

const runtime = (id: string, connectionId = 'conn-1', herdrSocket = ''): Runtime => ({
  id,
  connectionId,
  name: id,
  runtime: 'herdr',
  herdrSocket,
})

const listing = (
  id: string,
  readAt = 1,
  status: RuntimeSnapshot['status'] = 'online',
): RuntimeSnapshot => ({
  id,
  name: id,
  runtime: 'herdr',
  status,
  readAt,
  revision: readAt,
  spaces: [],
})

function createHarness(initialState: SharedState) {
  const state = shallowRef<SharedState>()
  const connections = computed(() => state.value?.connections ?? [])
  const runtimes = computed(() => state.value?.runtimes ?? [])
  const listedTopology = ref<RuntimeSnapshot[]>([])
  const topologyFresh = ref(false)
  const topologyLoaded = ref(false)
  const loadFailure = shallowRef<unknown>()
  const refreshing = ref(false)
  const undiscovered = computed(() =>
    runtimes.value.filter((item) => !listedTopology.value.some((listed) => listed.id === item.id)),
  )
  const discovered = computed(() => topologyLoaded.value && !undiscovered.value.length)

  let current = true
  let streamHandlers: StateEventHandlers | undefined
  let streamLive = true
  const calls: string[] = []
  const errors: unknown[] = []
  let postRefresh: () => Promise<void> = async () => {
    calls.push('postTopologyRefresh')
  }
  let runtimeReply: (id: string) => Promise<RuntimeSnapshot> = async (id) => listing(id, 10)
  let stateSnapshot = initialState

  const topology = createWorkspaceTopology({
    refs: {
      state,
      connections,
      runtimes,
      listedTopology,
      topologyFresh,
      topologyLoaded,
      loadFailure,
      refreshing,
      discovered,
    },
    context: () => ({ id: 1 }),
    isCurrent: () => current,
    requireCurrent: () => {
      if (!current) throw new Error('stale')
    },
    fetchState: async () => {
      calls.push('fetchState')
      return stateSnapshot
    },
    postTopologyRefresh: () => postRefresh(),
    fetchRuntimeTopology: async (id) => {
      calls.push(`fetchRuntime:${id}`)
      return runtimeReply(id)
    },
    subscribe: (handlers): StateSubscription => {
      calls.push('subscribe')
      streamHandlers = handlers
      return {
        ensureLive(staleMs?: number) {
          calls.push(`ensureLive:${staleMs ?? 'none'}`)
          return streamLive
        },
        close() {
          calls.push('close')
        },
      }
    },
    apply(snapshot) {
      state.value = snapshot
    },
    list(incoming) {
      const news = newerListings(
        listedTopology.value,
        incoming.filter((item) => runtimes.value.some((r) => r.id === item.id)),
      )
      topologyFresh.value = true
      loadFailure.value = undefined
      if (news.length) {
        const merged = new Map(listedTopology.value.map((item) => [item.id, item]))
        for (const item of news) merged.set(item.id, item)
        listedTopology.value = runtimes.value.flatMap((r) => merged.get(r.id) ?? [])
      }
      if (!undiscovered.value.length) topologyLoaded.value = true
    },
    resetDevices: () => void calls.push('resetDevices'),
    clearPageKey: () => void calls.push('clearPageKey'),
    setDevices: () => {},
    setAccount: () => {},
    notifyEvent: () => {},
    verifySession: async () => void calls.push('verifySession'),
    notifyError: (reason) => void errors.push(reason),
  })

  return {
    topology,
    state,
    listedTopology,
    topologyLoaded,
    discovered,
    loadFailure,
    refreshing,
    calls,
    errors,
    handlers: () => streamHandlers!,
    setStreamLive(value: boolean) {
      streamLive = value
    },
    setPostRefresh(fn: () => Promise<void>) {
      postRefresh = fn
    },
    setRuntimeReply(fn: (id: string) => Promise<RuntimeSnapshot>) {
      runtimeReply = fn
    },
    setStateSnapshot(next: SharedState) {
      stateSnapshot = next
    },
    setCurrent(value: boolean) {
      current = value
    },
  }
}

test('0-runtime boot loads immediately with topologyLoaded and discovered true', async () => {
  const h = createHarness(makeState([]))
  await h.topology.load()
  assert.equal(h.topologyLoaded.value, true)
  assert.equal(h.discovered.value, true)
  assert.equal(h.loadFailure.value, undefined)
  assert.deepEqual(h.calls, ['fetchState', 'resetDevices', 'subscribe'])
})

test('partial and hung runtimes keep discovered false until all runtimes report, and SSE errors isolate cleanly', async () => {
  const conn: Connection = { id: 'conn-1', name: 'Local', transport: 'local' }
  const h = createHarness(makeState([runtime('r1'), runtime('r2')], [conn]))
  await h.topology.load()
  assert.equal(h.topologyLoaded.value, true)
  assert.equal(h.discovered.value, false)

  // SSE failure while still undiscovered surfaces loadFailure.
  h.handlers().failed?.(new Error('stream down'))
  assert.match(String(h.loadFailure.value), /stream down/)

  // Reconnecting clears loadFailure; first healthy runtime arrives while sibling is still hung.
  await h.handlers().connected()
  assert.equal(h.loadFailure.value, undefined)
  h.handlers().topology(listing('r1', 1))
  assert.equal(h.listedTopology.value.length, 1)
  assert.equal(h.discovered.value, false)

  // Hung sibling eventually reports offline -> discovered becomes true.
  h.handlers().topology(listing('r2', 2, 'offline'))
  assert.equal(h.discovered.value, true)

  // Later transient SSE drops after discovery do not overwrite the UI with loadFailure.
  h.handlers().failed?.(new Error('transient drop'))
  assert.equal(h.loadFailure.value, undefined)
})

test('refreshRuntime isolates one runtime, drops identity-changed responses, and respects silent flag', async () => {
  const conn: Connection = { id: 'conn-1', name: 'Local', transport: 'local' }
  const h = createHarness(makeState([runtime('r1', 'conn-1', '/a.sock'), runtime('r2')], [conn]))
  await h.topology.load()
  await h.topology.refreshRuntime('r1')
  assert.deepEqual(
    h.listedTopology.value.map((item) => item.id),
    ['r1'],
  )
  assert.equal(h.calls.includes('fetchRuntime:r2'), false)

  // Identity change mid-flight discards stale snapshot.
  const pending = Promise.withResolvers<RuntimeSnapshot>()
  h.setRuntimeReply(() => pending.promise)
  const inflight = h.topology.refreshRuntime('r1')
  h.state.value = makeState([runtime('r1', 'conn-1', '/b.sock'), runtime('r2')], [conn])
  pending.resolve(listing('r1', 99))
  await inflight
  assert.equal(h.listedTopology.value[0]?.readAt, 10)

  // Silent error does not toast; explicit error does.
  h.setRuntimeReply(async () => {
    throw new Error('boom')
  })
  await h.topology.refreshRuntime('r1', true)
  assert.equal(h.errors.length, 0)
  await h.topology.refreshRuntime('r1', false)
  assert.equal(h.errors.length, 1)
})

test('a runtime refresh started before a stream reset cannot restore an old revision', async () => {
  const conn: Connection = { id: 'conn-1', name: 'Local', transport: 'local' }
  const h = createHarness(makeState([runtime('r1', 'conn-1', '/a.sock')], [conn]))
  await h.topology.load()
  await h.topology.refreshRuntime('r1')
  assert.equal(h.listedTopology.value[0]?.revision, 10)

  const pending = Promise.withResolvers<RuntimeSnapshot>()
  h.setRuntimeReply(() => pending.promise)
  const inflight = h.topology.refreshRuntime('r1')
  await h.handlers().connected()
  pending.resolve(listing('r1', 99))
  await inflight
  assert.equal(h.listedTopology.value[0]?.readAt, 0)
  assert.equal(h.listedTopology.value[0]?.revision, 0)
})

test('reload only syncs state; page return wakes live stream and skips redundant POST when reconnecting', async () => {
  const h = createHarness(makeState([runtime('r1')]))
  await h.topology.load()
  h.calls.length = 0

  await h.topology.reload()
  assert.deepEqual(h.calls, ['fetchState'])

  // Live stream on tab return -> POST /api/topology/refresh.
  h.calls.length = 0
  h.setStreamLive(true)
  h.topology.onPageReturn()
  assert.deepEqual(h.calls, ['ensureLive:20000', 'ensureLive:none', 'postTopologyRefresh'])

  // Stale stream on tab return -> reconnect handles fresh state + topology without POST.
  h.calls.length = 0
  h.setStreamLive(false)
  h.topology.onPageReturn()
  assert.deepEqual(h.calls, ['ensureLive:20000'])
})

test('refresh tracks refreshing state and routes errors to loadFailure or notifyError', async () => {
  const h = createHarness(makeState([runtime('r1')]))
  await h.topology.load()

  const inflight = Promise.withResolvers<void>()
  h.setPostRefresh(() => inflight.promise)
  const pending = h.topology.refresh(false)
  assert.equal(h.refreshing.value, true)
  inflight.reject(new Error('refresh failed'))
  await pending
  assert.equal(h.refreshing.value, false)
  // Still undiscovered -> error lands in loadFailure rather than toast.
  assert.match(String(h.loadFailure.value), /refresh failed/)
  assert.equal(h.errors.length, 0)

  // Once discovered, explicit refresh errors notify via toast.
  h.handlers().topology(listing('r1', 1))
  assert.equal(h.discovered.value, true)
  h.setPostRefresh(async () => {
    throw new Error('post down')
  })
  await h.topology.refresh(false)
  assert.equal(h.loadFailure.value, undefined)
  assert.equal(h.errors.length, 1)
})

test('instance switch during reconnect verifySession does not zero readAt on the new instance', async () => {
  const h = createHarness(makeState([runtime('r1')]))
  await h.topology.load()
  h.handlers().topology(listing('r1', 42))
  assert.equal(h.listedTopology.value[0]?.readAt, 42)
  // Initial connected clears checked; next connected awaits verifySession.
  await h.handlers().connected()
  h.handlers().topology(listing('r1', 50))
  assert.equal(h.listedTopology.value[0]?.readAt, 50)
  // Switch away while reconnect connected() runs.
  h.setCurrent(false)
  await h.handlers().connected()
  assert.equal(h.listedTopology.value[0]?.readAt, 50)
})
