import { computed, ref, shallowRef, toRaw, type Ref, type ShallowRef } from 'vue'
import { dequal } from 'dequal/lite'
import { defineStore } from 'pinia'
import {
  createEventHook,
  useDocumentVisibility,
  useEventListener,
  useIntervalFn,
  useNow,
} from '@vueuse/core'
import { api, apiContext, apiRevision, isCurrentApi, requireCurrentApi } from '../api/api.ts'
import { learnState } from '../api/known-state.ts'
import { subscribeState } from '../api/state-events.ts'
import type { DeviceSummary } from '../../../shared/presence.ts'
import { runtimeIdentity } from '../../../shared/connection-endpoint.ts'
import { t } from '../plugins/i18n.ts'
import { notify } from '../composables/notify.ts'
import { agentIndicator, canvasIndicators } from '../utils/workspace/canvas-status.ts'
import { terminalMuted } from '../utils/workspace/dnd.ts'
import {
  mergeLiveTopology,
  newerListings,
  recoveredRuntimes,
} from '../utils/workspace/live-topology.ts'
import { RetryDelay } from '../utils/workspace/retry-delay.ts'
import { orderedItems, useSidebarOrder } from '../composables/workspace/sidebar-order.ts'
import { workingSet } from '../utils/workspace/working-set.ts'
import { useDnd } from '../composables/workspace/dnd.ts'
import { retainBackgrounds } from '../composables/workspace/backgrounds.ts'
import { applyComposers } from '../composables/terminal/composers.ts'
import { liveTerminalMetadata } from '../composables/terminal/terminal-metadata.ts'
import {
  acknowledgeTerminalMetadata,
  retainTerminalMetadata,
} from '../composables/terminal/terminals.ts'
import { applyContentFont } from '../composables/settings/content-font.ts'
import { defaultWindowSize } from '../../../shared/window-size.ts'
import {
  isTerminalNode,
  type Canvas,
  type Connection,
  type NoteCanvasNode,
  type SharedState,
  type RuntimeSnapshot,
  type WindowSize,
} from '../api/types.ts'
import { useEditsStore } from './edits.ts'
import { useSessionStore } from './session.ts'
import { useViewStore } from './view.ts'

function workspaceCore() {
  /** The latest complete server snapshot; undefined until the first one arrives. */
  const state = shallowRef<SharedState>()
  const devices = shallowRef<DeviceSummary[]>([])
  const pageKey = ref('')
  function resetDevices() {
    devices.value = []
    pageKey.value = ''
  }
  // Stable across unrelated snapshots. A topology response belongs to one configuration.
  const configuration = computed<Pick<SharedState, 'connections' | 'runtimes'>>((previous) => {
    const { connections = [], runtimes = [] } = state.value ?? {}
    return previous && dequal(previous, { connections, runtimes })
      ? previous
      : { connections, runtimes }
  })
  const connections = computed(() => configuration.value.connections)
  const runtimes = computed(() => configuration.value.runtimes)
  /** Shared canvases with this browser's unsaved note and layout edits applied. */
  const canvases = ref<Canvas[]>([])
  const unplacedNotes = ref<NoteCanvasNode[]>([])
  const windowSizes = ref<Record<string, WindowSize>>({})
  const settings = computed(() => state.value?.settings)
  const allowedTransports = computed(() => state.value?.allowedTransports ?? [])
  const transportAllowed = (transport: Connection['transport']) =>
    allowedTransports.value.includes(transport)
  /** Each system canvas has its own background. */
  const systemBackgrounds = computed(() => ({
    overview: state.value?.overviewBackground ?? null,
    'working-set': state.value?.workingSetBackground ?? null,
  }))

  const listedTopology = ref<RuntimeSnapshot[]>([])
  const hook = { sync: async (): Promise<void> => {} }
  const { order: sidebarOrder, remember: rememberSidebarOrder } = useSidebarOrder(
    () => state.value?.navigationOrder,
    apiRevision,
    async (kind, ids) => {
      const context = apiContext()
      await api(
        `/api/navigation-order/${kind}`,
        { method: 'PATCH', body: JSON.stringify({ ids }) },
        context,
      )
      if (isCurrentApi(context)) await hook.sync()
    },
    notify.error,
  )
  const topologyFresh = ref(false)
  const topologyLoaded = ref(false)
  const loadFailure = shallowRef<unknown>()
  const refreshing = ref(false)
  const visibility = useDocumentVisibility()
  const pageVisible = computed(() => visibility.value === 'visible')
  /** Attention animates only from a current listing on a visible page. */
  const freshStatuses = computed(() => topologyFresh.value && pageVisible.value)
  return {
    state,
    devices,
    pageKey,
    resetDevices,
    configuration,
    connections,
    runtimes,
    canvases,
    unplacedNotes,
    windowSizes,
    settings,
    allowedTransports,
    transportAllowed,
    systemBackgrounds,
    listedTopology,
    sidebarOrder,
    rememberSidebarOrder,
    topologyFresh,
    topologyLoaded,
    loadFailure,
    refreshing,
    pageVisible,
    freshStatuses,
    hook,
  }
}
type WorkspaceCore = ReturnType<typeof workspaceCore>

function indexNotes(unplaced: NoteCanvasNode[], canvases: Canvas[]) {
  const result = new Map<
    string,
    { note: NoteCanvasNode; names: string[]; references: NoteCanvasNode[] }
  >()
  for (const note of unplaced) result.set(note.id, { note, names: [], references: [note] })
  for (const canvas of canvases)
    for (const note of canvas.nodes) {
      if (note.type !== 'note') continue
      const row = result.get(note.id)
      if (row) {
        row.names.push(canvas.name)
        row.references.push(note)
      } else result.set(note.id, { note, names: [canvas.name], references: [note] })
    }
  return result
}

function workspaceReading(core: WorkspaceCore) {
  const {
    state,
    connections,
    runtimes,
    canvases,
    unplacedNotes,
    windowSizes,
    listedTopology,
    sidebarOrder,
    topologyLoaded,
  } = core
  const notes = computed(() => indexNotes(unplacedNotes.value, orderedCanvases.value))
  const noteById = (id: string) => notes.value.get(id)?.note
  const orderedConnections = computed(() =>
    orderedItems(connections.value, sidebarOrder.connections.value),
  )
  const orderedCanvases = computed(() => orderedItems(canvases.value, sidebarOrder.canvases.value))
  const connectionGroups = computed(() => {
    const current = mergeLiveTopology(listedTopology.value, liveTerminalMetadata.value)
    const listings = new Map(current.map((listing) => [listing.id, listing]))
    return orderedConnections.value.map((connection) => ({
      id: connection.id,
      name: connection.name,
      connection,
      runtimes: runtimes.value
        .filter((runtime) => runtime.connectionId === connection.id)
        .map((runtime) => ({ runtime, listing: listings.get(runtime.id) })),
    }))
  })
  const topology = computed(() =>
    connectionGroups.value.flatMap((group) =>
      group.runtimes.flatMap(({ listing }) => listing ?? []),
    ),
  )
  const undiscoveredRuntimes = computed(() =>
    runtimes.value.filter((runtime) => !topology.value.some((item) => item.id === runtime.id)),
  )
  const pending = computed(() => !state.value || !topologyLoaded.value)
  const discovered = computed(() => topologyLoaded.value && !undiscoveredRuntimes.value.length)

  const allWindows = computed(() =>
    connectionGroups.value.flatMap(({ connection, runtimes }) =>
      runtimes.flatMap(({ runtime, listing }) =>
        !listing
          ? []
          : listing.spaces.flatMap((space) =>
              space.terminals.map((window) => ({
                connection,
                runtime,
                listing,
                runtimeId: runtime.id,
                space,
                window,
                key: window.id,
              })),
            ),
      ),
    ),
  )
  /** Canvases holding each window, in sidebar order; live windows are also in Overview. */
  const canvasesByWindow = computed(() => {
    const result = new Map<string, { id: string; name: string }[]>(),
      overview = { id: 'overview', name: t('app.overview') }
    for (const { window } of allWindows.value) result.set(window.id, [overview])
    for (const canvas of orderedCanvases.value)
      for (const node of canvas.nodes) {
        if (!isTerminalNode(node)) continue
        const list = result.get(node.id)
        if (list) list.push(canvas)
        else result.set(node.id, [canvas])
      }
    return result
  })
  /** Windows that some custom canvas already shows. */
  const placedWindows = computed<Set<string>>((previous) => {
    const ids = new Set<string>()
    for (const canvas of canvases.value)
      for (const node of canvas.nodes) if (isTerminalNode(node)) ids.add(node.id)
    return previous?.size === ids.size && [...ids].every((id) => previous.has(id)) ? previous : ids
  })
  const terminals = computed(
    () => new Map(allWindows.value.map((entry) => [entry.window.id, entry])),
  )
  const terminalFor = (id: string) => terminals.value.get(id)
  function windowSize(id: string): WindowSize {
    return windowSizes.value[id] || defaultWindowSize
  }
  function canvasName(id: string) {
    if (id === 'overview') return t('app.overview')
    if (id === 'working-set') return t('app.workingSet')
    return canvases.value.find((canvas) => canvas.id === id)?.name || t('app.canvas')
  }
  function windowCanvases(terminalId: string) {
    return canvasesByWindow.value.get(terminalId) || []
  }
  return {
    notes,
    noteById,
    orderedConnections,
    orderedCanvases,
    connectionGroups,
    topology,
    undiscoveredRuntimes,
    pending,
    discovered,
    allWindows,
    canvasesByWindow,
    placedWindows,
    terminals,
    terminalFor,
    windowSize,
    canvasName,
    windowCanvases,
  }
}
type WorkspaceReading = ReturnType<typeof workspaceReading>

function workspaceLive(core: WorkspaceCore, reading: WorkspaceReading) {
  const { state, canvases } = core
  const { topology, discovered } = reading
  /** Quieted terminals and canvases report nothing in summaries, as their cards already do. */
  const dnd = useDnd()
  const held = computed(
    () => new Set((state.value?.automation.takeovers ?? []).map((item) => item.terminalId)),
  )
  /** One rule everywhere: manual Do not disturb, canvas Do not disturb, or an agent holding it. */
  const muted = (terminalId: string) =>
    terminalMuted({
      windowMuted: dnd.windowMuted(terminalId),
      canvases: reading.windowCanvases(terminalId).map((canvas) => canvas.id),
      canvasMuted: dnd.canvasMuted,
      held: held.value.has(terminalId),
    })
  const indicators = computed(() => {
    if (!discovered.value) return {}
    const assets = useViewStore().features.includes('assets')
    return canvasIndicators(
      canvases.value,
      topology.value,
      (node) => assets || node.type !== 'asset',
      { window: muted, canvas: dnd.canvasMuted },
    )
  })
  // Recent settled windows age out of the working set without any other change.
  const clock = useNow({ scheduler: (update) => useIntervalFn(update, 30_000) })
  const windowReads = computed<SharedState['windowReads']>((previous) => {
    const reads = state.value?.windowReads ?? {}
    return previous && dequal(reads, previous) ? previous : reads
  })
  const workingSetEntries = computed(() =>
    discovered.value
      ? workingSet(topology.value, windowReads.value, clock.value.getTime(), muted)
      : [],
  )
  // Each terminal may have several agent panes. Paging follows first occurrence, in read order.
  const workingSetIds = computed<Set<string>>((previous) => {
    const ids = new Set(workingSetEntries.value.map((entry) => entry.terminalId))
    return previous?.size === ids.size && dequal([...previous], [...ids]) ? previous : ids
  })
  const workingSetIndicator = computed(() =>
    agentIndicator(workingSetEntries.value, dnd.canvasMuted('working-set')),
  )
  return {
    dnd,
    muted,
    indicators,
    windowReads,
    workingSetEntries,
    workingSetIds,
    workingSetIndicator,
  }
}

function changedRuntimesOf(
  runtimes: SharedState['runtimes'],
  connections: Connection[],
  snapshot: SharedState,
) {
  // Compare against the held snapshot before adopting this one: only an endpoint change clears
  // a Runtime's live terminals, and a rewritten Runtime name changes none.
  return runtimes
    .filter((previous) => {
      const next = snapshot.runtimes.find((runtime) => runtime.id === previous.id)
      return (
        next &&
        runtimeIdentity(
          previous,
          connections.find((connection) => connection.id === previous.connectionId),
        ) !==
          runtimeIdentity(
            next,
            snapshot.connections.find((connection) => connection.id === next.connectionId),
          )
      )
    })
    .map((runtime) => runtime.id)
}

function pendingWindowSizes(
  snapshot: SharedState,
  edits: ReturnType<typeof useEditsStore>,
  current: Record<string, WindowSize>,
) {
  const sizes = { ...snapshot.windowSizes }
  for (const canvas of snapshot.canvases)
    for (const [id, patch] of edits.pendingLayouts.get(canvas.id) || []) {
      const node = canvas.nodes.find((item) => item.id === id)
      if (node && isTerminalNode(node) && (patch.width !== undefined || patch.height !== undefined))
        sizes[node.id] = {
          ...(sizes[node.id] || current[node.id] || defaultWindowSize),
          ...(patch.width === undefined ? {} : { width: patch.width }),
          ...(patch.height === undefined ? {} : { height: patch.height }),
        }
    }
  return sizes
}

function mergedCanvases(
  snapshot: SharedState,
  edits: ReturnType<typeof useEditsStore>,
  sizes: Record<string, WindowSize>,
  held: Canvas[],
  noteEdits: ReturnType<ReturnType<typeof useEditsStore>['noteEdits']>,
) {
  const byId = new Map(held.map((canvas) => [canvas.id, canvas]))
  return snapshot.canvases.map((canvas) => {
    const previous = byId.get(canvas.id)
    const pending = edits.pendingLayouts.get(canvas.id)
    const nodes = canvas.nodes.map((node) => ({
      ...node,
      ...pending?.get(node.id),
      ...(node.type === 'note' ? noteEdits.get(node.id)?.patch : {}),
      ...(isTerminalNode(node) ? sizes[node.id] : {}),
    }))
    const next = { ...canvas, nodes }
    return previous && dequal(previous, next) ? previous : next
  })
}

function mergeListings(
  held: readonly RuntimeSnapshot[],
  news: readonly RuntimeSnapshot[],
  runtimes: readonly { id: string }[],
) {
  const merged = new Map(held.map((listing) => [listing.id, listing]))
  for (const listing of news) merged.set(listing.id, listing)
  return runtimes.flatMap((runtime) => merged.get(runtime.id) ?? [])
}

function createListingRetry(refresh: (silent?: boolean) => Promise<void>) {
  let listingRetry: ReturnType<typeof setTimeout> | undefined
  const listingDelay = new RetryDelay(2000, 30_000)
  return {
    retryListing() {
      clearTimeout(listingRetry)
      listingRetry = setTimeout(() => {
        listingRetry = undefined
        void refresh(true)
      }, listingDelay.take())
    },
    settleListing() {
      clearTimeout(listingRetry)
      listingRetry = undefined
      listingDelay.reset()
    },
  }
}

function createTopologyReader(deps: {
  state: ShallowRef<SharedState | undefined>
  configuration: { readonly value: Pick<SharedState, 'connections' | 'runtimes'> }
  topologyLoaded: Ref<boolean>
  topologyFresh: Ref<boolean>
  loadFailure: ShallowRef<unknown>
  refreshing: Ref<boolean>
  list: (incoming: readonly RuntimeSnapshot[]) => void
  undiscovered: () => unknown[]
}) {
  let request: Promise<void> | undefined
  let readAgain = false
  const { retryListing, settleListing } = createListingRetry((silent) => refresh(silent))
  async function read(
    silent: boolean,
    context: ReturnType<typeof apiContext>,
    requested: Pick<SharedState, 'connections' | 'runtimes'>,
  ) {
    try {
      const body = await api<{ runtimes: RuntimeSnapshot[] }>('/api/topology')
      if (requested !== deps.configuration.value) return
      deps.topologyLoaded.value = true
      deps.loadFailure.value = undefined
      settleListing()
      deps.list(body.runtimes)
    } catch (reason) {
      if (isCurrentApi(context)) {
        deps.topologyFresh.value = false
        retryListing()
        if (!deps.topologyLoaded.value || deps.undiscovered().length)
          deps.loadFailure.value = reason
        else if (!silent) notify.error(reason)
      }
    } finally {
      if (isCurrentApi(context)) {
        deps.refreshing.value = false
        request = undefined
        const again = readAgain || requested !== deps.configuration.value
        readAgain = false
        if (again) void refresh(true)
      }
    }
  }
  async function refresh(silent = false): Promise<void> {
    if (request) {
      if (silent) {
        readAgain = true
        return
      }
      await request
      return refresh()
    }
    if (!deps.state.value) return
    deps.refreshing.value = !silent
    request = read(silent, apiContext(), deps.configuration.value)
    return request
  }
  function cancel() {
    request = undefined
    readAgain = false
    settleListing()
  }
  return { refresh, cancel }
}

function subscribeWorkspace(deps: {
  session: ReturnType<typeof useSessionStore>
  resetDevices: () => void
  listedTopology: Ref<RuntimeSnapshot[]>
  devices: ShallowRef<DeviceSummary[]>
  pageKey: Ref<string>
  topologyFresh: Ref<boolean>
  apply: (snapshot: SharedState) => void
  list: (incoming: readonly RuntimeSnapshot[]) => void
  notified: { trigger: (value: unknown) => void }
}) {
  deps.resetDevices()
  // Activation or sign-in has just checked the session; only a reconnected stream checks again.
  let checked = true
  return subscribeState({
    // All of it is sent again, perhaps by a restarted server with a clock of its own. That server
    // may also be another version, which decides whether the workspace stays.
    async connected() {
      if (checked) checked = false
      else await deps.session.verifySession()
      deps.listedTopology.value = deps.listedTopology.value.map((listing) => ({
        ...listing,
        readAt: 0,
      }))
    },
    disconnected() {
      checked = false
      deps.pageKey.value = ''
      deps.topologyFresh.value = false
    },
    devices(event) {
      // A stream repeats a bitmap only when it changes.
      const avatars = new Map(deps.devices.value.map(({ id, avatar }) => [id, avatar]))
      deps.devices.value = event.devices.map((item) =>
        item.avatar ? item : { ...item, avatar: avatars.get(item.id) ?? '' },
      )
      deps.pageKey.value = event.pageKey
    },
    state: (snapshot) => deps.apply(snapshot as SharedState),
    topology: (listing) => deps.list([listing as RuntimeSnapshot]),
    account(name) {
      deps.session.username = name
    },
    notification: (event) => void deps.notified.trigger(event),
  })
}

function clearWorkspace(core: WorkspaceCore) {
  core.resetDevices()
  core.state.value = undefined
  core.canvases.value = []
  core.unplacedNotes.value = []
  core.windowSizes.value = {}
  core.listedTopology.value = []
  core.topologyFresh.value = false
  core.topologyLoaded.value = false
  core.loadFailure.value = undefined
  core.refreshing.value = false
}

function watchPageReturn(refresh: (silent?: boolean) => Promise<void>) {
  // A page coming back reads once: its event stream may not have noticed the absence yet.
  useEventListener(document, 'visibilitychange', () => {
    if (document.visibilityState === 'visible') void refresh(true)
  })
}

function workspaceActions(core: WorkspaceCore, reading: WorkspaceReading) {
  const {
    state,
    devices,
    pageKey,
    resetDevices,
    configuration,
    connections,
    runtimes,
    canvases,
    unplacedNotes,
    windowSizes,
    listedTopology,
    topologyFresh,
    topologyLoaded,
    loadFailure,
    refreshing,
    hook,
  } = core
  const { undiscoveredRuntimes } = reading

  const notified = createEventHook<unknown>()
  let stateEvents: ReturnType<typeof subscribeState> | undefined

  function apply(snapshot: SharedState) {
    if (!learnState(snapshot)) return
    const edits = useEditsStore()
    edits.adopt(snapshot.canvases, snapshot.unplacedNotes)
    const changedRuntimes = changedRuntimesOf(runtimes.value, connections.value, snapshot)
    const previousConfiguration = configuration.value
    state.value = snapshot
    const topologyChanged = configuration.value !== previousConfiguration
    applyComposers(snapshot.composers)
    retainBackgrounds(
      [
        snapshot.overviewBackground,
        snapshot.workingSetBackground,
        ...snapshot.canvases.map((canvas) => canvas.background),
      ].flatMap((background) => (background ? [background.url] : [])),
    )
    applyContentFont(snapshot.settings.contentFont)
    const sizes = pendingWindowSizes(snapshot, edits, windowSizes.value)
    if (!dequal(toRaw(windowSizes.value), sizes)) windowSizes.value = sizes
    retainTerminalMetadata(
      snapshot.runtimes.map((runtime) => runtime.id),
      changedRuntimes,
    )
    const noteEdits = edits.noteEdits()
    unplacedNotes.value = snapshot.unplacedNotes.map((note) => ({
      ...note,
      ...noteEdits.get(note.id)?.patch,
    }))
    const held = toRaw(canvases.value)
    const nextCanvases = mergedCanvases(snapshot, edits, sizes, held, noteEdits)
    if (held.length !== nextCanvases.length || nextCanvases.some((c, i) => c !== held[i]))
      canvases.value = nextCanvases
    edits.settle(canvases.value)
    if (topologyChanged) {
      topologyFresh.value = false
      listedTopology.value = listedTopology.value.filter(
        (listing) =>
          !changedRuntimes.includes(listing.id) &&
          snapshot.runtimes.some((runtime) => runtime.id === listing.id),
      )
      if (topologyLoaded.value) void refresh(true)
    }
  }
  async function sync() {
    const previous = state.value
    const snapshot = await api<SharedState>('/api/state')
    if (state.value !== previous && state.value?.instanceId !== snapshot.instanceId) return
    apply(snapshot)
  }
  hook.sync = sync

  /** Takes what the server listed, pushed or asked for, unless a later read of it is here. */
  function list(incoming: readonly RuntimeSnapshot[]) {
    const news = newerListings(
      listedTopology.value,
      incoming.filter((listing) => runtimes.value.some((runtime) => runtime.id === listing.id)),
    )
    topologyFresh.value = true
    if (news.length) {
      const held = listedTopology.value
      listedTopology.value = mergeListings(held, news, runtimes.value)
      acknowledgeTerminalMetadata(news, recoveredRuntimes(held, news))
    }
    // Pushes alone can complete what a failed first read began.
    if (!undiscoveredRuntimes.value.length) {
      topologyLoaded.value = true
      loadFailure.value = undefined
    }
  }

  const topology = createTopologyReader({
    state,
    configuration,
    topologyLoaded,
    topologyFresh,
    loadFailure,
    refreshing,
    list,
    undiscovered: () => undiscoveredRuntimes.value,
  })
  const refresh = topology.refresh
  /** After a change the server made on request: take its snapshot, then rediscover windows. */
  async function reload() {
    await sync()
    await refresh()
  }
  function listen() {
    stateEvents?.close()
    stateEvents = subscribeWorkspace({
      session: useSessionStore(),
      resetDevices,
      listedTopology,
      devices,
      pageKey,
      topologyFresh,
      apply,
      list,
      notified,
    })
  }
  async function load() {
    const context = apiContext()
    loadFailure.value = undefined
    try {
      await sync()
      requireCurrentApi(context)
      await refresh()
      requireCurrentApi(context)
      listen()
    } catch (reason) {
      if (isCurrentApi(context)) loadFailure.value = reason
    }
  }
  watchPageReturn(refresh)

  /**
   * Forget the instance: its snapshot, its windows and this browser's pending work. Everything else
   * that belongs to a session watches `apiRevision`, which changes with it.
   */
  function reset() {
    useEditsStore().suspend()
    stateEvents?.close()
    stateEvents = undefined
    topology.cancel()
    clearWorkspace(core)
  }
  return {
    onNotification: notified.on,
    apply,
    sync,
    refresh,
    reload,
    listen,
    load,
    reset,
  }
}

/** The signed-in instance's shared state and the native windows discovered behind it. */
export const useWorkspaceStore = defineStore('workspace', () => {
  const core = workspaceCore()
  const reading = workspaceReading(core)
  const live = workspaceLive(core, reading)
  const actions = workspaceActions(core, reading)
  return {
    state: core.state,
    devices: core.devices,
    pageKey: core.pageKey,
    connections: core.connections,
    runtimes: core.runtimes,
    canvases: core.canvases,
    notes: reading.notes,
    noteById: reading.noteById,
    windowSizes: core.windowSizes,
    settings: core.settings,
    allowedTransports: core.allowedTransports,
    transportAllowed: core.transportAllowed,
    systemBackgrounds: core.systemBackgrounds,
    listedTopology: core.listedTopology,
    topology: reading.topology,
    orderedConnections: reading.orderedConnections,
    orderedCanvases: reading.orderedCanvases,
    rememberSidebarOrder: core.rememberSidebarOrder,
    topologyLoaded: core.topologyLoaded,
    loadFailure: core.loadFailure,
    refreshing: core.refreshing,
    pageVisible: core.pageVisible,
    freshStatuses: core.freshStatuses,
    undiscoveredRuntimes: reading.undiscoveredRuntimes,
    pending: reading.pending,
    discovered: reading.discovered,
    allWindows: reading.allWindows,
    placedWindows: reading.placedWindows,
    connectionGroups: reading.connectionGroups,
    muted: live.muted,
    indicators: live.indicators,
    workingSetEntries: live.workingSetEntries,
    workingSetIds: live.workingSetIds,
    workingSetIndicator: live.workingSetIndicator,
    windowSize: reading.windowSize,
    terminalFor: reading.terminalFor,
    windowCanvases: reading.windowCanvases,
    canvasName: reading.canvasName,
    onNotification: actions.onNotification,
    apply: actions.apply,
    sync: actions.sync,
    refresh: actions.refresh,
    reload: actions.reload,
    load: actions.load,
    reset: actions.reset,
  }
})
