import { computed, ref, shallowRef, toRaw } from 'vue'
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
import { subscribeState } from '../api/state-events.ts'
import type { DeviceSummary } from '../../../shared/presence.ts'
import { runtimeIdentity } from '../../../shared/connection-endpoint.ts'
import { t } from '../plugins/i18n.ts'
import { notify } from '../composables/notify.ts'
import { agentIndicator, canvasIndicators } from '../utils/workspace/canvas-status.ts'
import {
  focusedCompletionStatus,
  projectFocusedTopology,
  type FocusedStatus,
} from '../utils/workspace/completion-focus.ts'
import { mergeLiveTopology, newerListings } from '../utils/workspace/live-topology.ts'
import { RetryDelay } from '../utils/workspace/retry-delay.ts'
import { orderedItems, useSidebarOrder } from '../composables/workspace/sidebar-order.ts'
import { workingSet } from '../utils/workspace/working-set.ts'
import { useDnd } from '../composables/workspace/dnd.ts'
import { retainBackgrounds } from '../composables/workspace/backgrounds.ts'
import { applyComposers } from '../composables/terminal/composers.ts'
import { clearCaptureTrust } from '../composables/terminal/capture-trust.ts'
import { hideMobileKeyboard } from '../composables/terminal/mobile-keyboard.ts'
import { liveTerminalMetadata } from '../composables/terminal/terminal-metadata.ts'
import { terminalReadFocus } from '../composables/terminal/terminal-read-focus.ts'
import {
  acknowledgeTerminalMetadata,
  clearTerminals,
  retainTerminalMetadata,
} from '../composables/terminal/terminals.ts'
import { closeTrustedPreview } from '../composables/files/trusted-preview.ts'
import { applyContentFont, resetContentFont } from '../composables/settings/content-font.ts'
import { defaultWindowSize } from '../../../shared/window-size.ts'
import {
  isTerminalNode,
  type Canvas,
  type NoteCanvasNode,
  type SharedState,
  type RuntimeSnapshot,
  type WindowSize,
} from '../api/types.ts'
import { useEditsStore } from './edits.ts'
import { useSessionStore } from './session.ts'
import { useViewStore } from './view.ts'

/** The signed-in instance's shared state and the native windows discovered behind it. */
export const useWorkspaceStore = defineStore('workspace', () => {
  /** The latest complete server snapshot; undefined until the first one arrives. */
  const state = shallowRef<SharedState>()
  const devices = shallowRef<DeviceSummary[]>([])
  const pageKey = ref('')
  function resetDevices() {
    devices.value = []
    pageKey.value = ''
  }
  // Stable across unrelated snapshots. A topology response belongs to one configuration.
  const configuration = shallowRef<Pick<SharedState, 'connections' | 'runtimes'>>()
  const connections = computed(() => configuration.value?.connections ?? [])
  const runtimes = computed(() => configuration.value?.runtimes ?? [])
  /** Shared canvases with this browser's unsaved note and layout edits applied. */
  const canvases = ref<Canvas[]>([])
  const unplacedNotes = ref<NoteCanvasNode[]>([])
  const notes = computed(() => {
    const result = new Map<
      string,
      { note: NoteCanvasNode; names: string[]; references: NoteCanvasNode[] }
    >()
    for (const note of unplacedNotes.value)
      result.set(note.id, { note, names: [], references: [note] })
    for (const canvas of orderedCanvases.value)
      for (const note of canvas.nodes) {
        if (note.type !== 'note') continue
        const row = result.get(note.id)
        if (row) {
          row.names.push(canvas.name)
          row.references.push(note)
        } else result.set(note.id, { note, names: [canvas.name], references: [note] })
      }
    return result
  })
  const noteById = (id: string) => notes.value.get(id)?.note
  const windowSizes = ref<Record<string, WindowSize>>({})
  const settings = computed(() => state.value?.settings)
  /** Each system canvas has its own background. */
  const systemBackgrounds = computed(() => ({
    overview: state.value?.overviewBackground ?? null,
    'working-set': state.value?.workingSetBackground ?? null,
  }))

  const listedTopology = ref<RuntimeSnapshot[]>([])
  const rawTopology = computed(() =>
    mergeLiveTopology(listedTopology.value, liveTerminalMetadata.value),
  )
  const focusedStatus = computed<FocusedStatus | undefined>((previous) =>
    focusedCompletionStatus(rawTopology.value, terminalReadFocus.value, previous),
  )
  const displayedTopology = computed(() =>
    projectFocusedTopology(rawTopology.value, focusedStatus.value),
  )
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
      if (isCurrentApi(context)) await sync()
    },
    notify.error,
  )
  const orderedConnections = computed(() =>
    orderedItems(connections.value, sidebarOrder.connections.value),
  )
  const orderedCanvases = computed(() => orderedItems(canvases.value, sidebarOrder.canvases.value))
  const connectionGroups = computed(() => {
    const listings = new Map(displayedTopology.value.map((listing) => [listing.id, listing]))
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
  const topologyFresh = ref(false)
  const topologyLoaded = ref(false)
  const loadFailure = shallowRef<unknown>()
  const refreshing = ref(false)
  const visibility = useDocumentVisibility()
  const pageVisible = computed(() => visibility.value === 'visible')
  /** Attention animates only from a current listing on a visible page. */
  const freshStatuses = computed(() => topologyFresh.value && pageVisible.value)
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
  /** Quieted terminals and canvases report nothing in summaries, as their cards already do. */
  const dnd = useDnd()
  const indicators = computed(() => {
    if (!discovered.value) return {}
    const assets = useViewStore().features.includes('assets')
    return canvasIndicators(
      canvases.value,
      topology.value,
      (node) => assets || node.type !== 'asset',
      { window: dnd.windowMuted, canvas: dnd.canvasMuted },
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
      ? workingSet(topology.value, windowReads.value, clock.value.getTime(), dnd.windowMuted)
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

  const notified = createEventHook<unknown>()
  let stateEvents: ReturnType<typeof subscribeState> | undefined
  let topologyRequest: Promise<void> | undefined
  // A read asked for while one runs follows it: the running one may have begun before the change.
  let readAgain = false
  // A full read that failed is tried again, later each time, until one succeeds. Nothing else
  // asks: changes are pushed, and a connection with no listing has nothing to push.
  let listingRetry: ReturnType<typeof setTimeout> | undefined
  const listingDelay = new RetryDelay(2000, 30_000)
  function retryListing() {
    clearTimeout(listingRetry)
    listingRetry = setTimeout(() => {
      listingRetry = undefined
      void refresh(true)
    }, listingDelay.take())
  }
  function settleListing() {
    clearTimeout(listingRetry)
    listingRetry = undefined
    listingDelay.reset()
  }

  function apply(snapshot: SharedState) {
    if (state.value?.instanceId === snapshot.instanceId && snapshot.revision < state.value.revision)
      return
    const edits = useEditsStore()
    edits.adopt(snapshot.canvases, snapshot.unplacedNotes)
    // Compare against the held snapshot before adopting this one: only an endpoint change clears
    // a Runtime's live terminals, and a rewritten Runtime name changes none.
    const changedRuntimes = runtimes.value
      .filter((previous) => {
        const next = snapshot.runtimes.find((runtime) => runtime.id === previous.id)
        return (
          next &&
          runtimeIdentity(
            previous,
            connections.value.find((connection) => connection.id === previous.connectionId),
          ) !==
            runtimeIdentity(
              next,
              snapshot.connections.find((connection) => connection.id === next.connectionId),
            )
        )
      })
      .map((runtime) => runtime.id)
    const topologyChanged =
      !dequal(connections.value, snapshot.connections) || !dequal(runtimes.value, snapshot.runtimes)
    if (topologyChanged)
      configuration.value = { connections: snapshot.connections, runtimes: snapshot.runtimes }
    state.value = snapshot
    applyComposers(snapshot.composers)
    retainBackgrounds(
      [
        snapshot.overviewBackground,
        snapshot.workingSetBackground,
        ...snapshot.canvases.map((canvas) => canvas.background),
      ].flatMap((background) => (background ? [background.url] : [])),
    )
    applyContentFont(snapshot.settings.contentFont)
    const sizes = { ...snapshot.windowSizes }
    for (const canvas of snapshot.canvases)
      for (const [id, patch] of edits.pendingLayouts.get(canvas.id) || []) {
        const node = canvas.nodes.find((item) => item.id === id)
        if (
          node &&
          isTerminalNode(node) &&
          (patch.width !== undefined || patch.height !== undefined)
        )
          sizes[node.id] = {
            ...(sizes[node.id] || windowSize(node.id)),
            ...(patch.width === undefined ? {} : { width: patch.width }),
            ...(patch.height === undefined ? {} : { height: patch.height }),
          }
      }
    if (!dequal(toRaw(windowSizes.value), sizes)) windowSizes.value = sizes
    retainTerminalMetadata(
      snapshot.runtimes.map((runtime) => runtime.id),
      changedRuntimes,
    )
    const noteDrafts = edits.noteDrafts()
    unplacedNotes.value = snapshot.unplacedNotes.map((note) => ({
      ...note,
      ...noteDrafts.get(note.id),
    }))
    const held = toRaw(canvases.value)
    const byId = new Map(held.map((canvas) => [canvas.id, canvas]))
    const nextCanvases = snapshot.canvases.map((canvas) => {
      const previous = byId.get(canvas.id)
      const pending = edits.pendingLayouts.get(canvas.id)
      const nodes = canvas.nodes.map((node) => ({
        ...node,
        ...pending?.get(node.id),
        ...(node.type === 'note' ? noteDrafts.get(node.id) : {}),
        ...(isTerminalNode(node) ? sizes[node.id] : {}),
      }))
      const next = { ...canvas, nodes }
      return previous && dequal(previous, next) ? previous : next
    })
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

  /** Takes what the server listed, pushed or asked for, unless a later read of it is here. */
  function list(incoming: readonly RuntimeSnapshot[]) {
    const news = newerListings(
      listedTopology.value,
      incoming.filter((listing) => runtimes.value.some((runtime) => runtime.id === listing.id)),
    )
    topologyFresh.value = true
    if (news.length) {
      const merged = new Map(listedTopology.value.map((listing) => [listing.id, listing]))
      for (const listing of news) merged.set(listing.id, listing)
      listedTopology.value = runtimes.value.flatMap((runtime) => merged.get(runtime.id) ?? [])
      acknowledgeTerminalMetadata(news)
    }
    // Pushes alone can complete what a failed first read began.
    if (!undiscoveredRuntimes.value.length) {
      topologyLoaded.value = true
      loadFailure.value = undefined
    }
  }
  /** Reads every connection once. A silent refresh follows one in flight and reports nothing. */
  async function refresh(silent = false): Promise<void> {
    if (topologyRequest) {
      if (silent) {
        readAgain = true
        return
      }
      await topologyRequest
      return refresh()
    }
    if (!state.value) return
    refreshing.value = !silent
    const context = apiContext()
    const requested = configuration.value
    topologyRequest = (async () => {
      try {
        const body = await api<{ runtimes: RuntimeSnapshot[] }>('/api/topology')
        if (requested !== configuration.value) return
        topologyLoaded.value = true
        loadFailure.value = undefined
        settleListing()
        list(body.runtimes)
      } catch (reason) {
        if (isCurrentApi(context)) {
          topologyFresh.value = false
          retryListing()
          if (!topologyLoaded.value || undiscoveredRuntimes.value.length) loadFailure.value = reason
          else if (!silent) notify.error(reason)
        }
      } finally {
        if (isCurrentApi(context)) {
          refreshing.value = false
          topologyRequest = undefined
          const again = readAgain || requested !== configuration.value
          readAgain = false
          if (again) void refresh(true)
        }
      }
    })()
    return topologyRequest
  }
  /** After a change the server made on request: take its snapshot, then rediscover windows. */
  async function reload() {
    await sync()
    await refresh()
  }
  function listen() {
    stateEvents?.close()
    resetDevices()
    const session = useSessionStore()
    stateEvents = subscribeState({
      // All of it is sent again, perhaps by a restarted server with a clock of its own.
      connected() {
        listedTopology.value = listedTopology.value.map((listing) => ({ ...listing, readAt: 0 }))
      },
      disconnected() {
        pageKey.value = ''
        topologyFresh.value = false
      },
      devices(event) {
        // A stream repeats a bitmap only when it changes.
        const avatars = new Map(devices.value.map(({ id, avatar }) => [id, avatar]))
        devices.value = event.devices.map((item) =>
          item.avatar ? item : { ...item, avatar: avatars.get(item.id) ?? '' },
        )
        pageKey.value = event.pageKey
      },
      state: (snapshot) => apply(snapshot as SharedState),
      topology: (listing) => list([listing as RuntimeSnapshot]),
      account(name) {
        session.username = name
      },
      notification: (event) => void notified.trigger(event),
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
  // A page coming back reads once: its event stream may not have noticed the absence yet.
  useEventListener(document, 'visibilitychange', () => {
    if (document.visibilityState === 'visible') void refresh(true)
  })

  /** Forget the instance: its snapshot, windows, terminals and this browser's pending work. */
  function reset() {
    useEditsStore().suspend()
    stateEvents?.close()
    stateEvents = undefined
    resetDevices()
    closeTrustedPreview()
    clearCaptureTrust()
    clearTerminals()
    hideMobileKeyboard()
    resetContentFont()
    state.value = undefined
    configuration.value = undefined
    canvases.value = []
    unplacedNotes.value = []
    windowSizes.value = {}
    listedTopology.value = []
    topologyFresh.value = false
    topologyLoaded.value = false
    loadFailure.value = undefined
    refreshing.value = false
    topologyRequest = undefined
    readAgain = false
    settleListing()
  }

  return {
    state,
    devices,
    pageKey,
    connections,
    runtimes,
    canvases,
    notes,
    noteById,
    windowSizes,
    settings,
    systemBackgrounds,
    listedTopology,
    rawTopology,
    topology,
    orderedConnections,
    orderedCanvases,
    rememberSidebarOrder,
    topologyLoaded,
    loadFailure,
    refreshing,
    pageVisible,
    freshStatuses,
    undiscoveredRuntimes,
    pending,
    discovered,
    allWindows,
    placedWindows,
    connectionGroups,
    indicators,
    workingSetEntries,
    workingSetIds,
    workingSetIndicator,
    windowSize,
    terminalFor,
    windowCanvases,
    canvasName,
    onNotification: notified.on,
    apply,
    sync,
    refresh,
    reload,
    load,
    reset,
  }
})
