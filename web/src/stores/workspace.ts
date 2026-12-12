import { computed, ref, shallowRef } from 'vue'
import { defineStore } from 'pinia'
import {
  createEventHook,
  useDocumentVisibility,
  useEventListener,
  useIntervalFn,
  useNow,
} from '@vueuse/core'
import { api, apiContext, apiRevision, isCurrentApi, requireCurrentApi } from '../api/api'
import { subscribeState } from '../api/state-events'
import { t } from '../plugins/i18n'
import { notify } from '../composables/notify'
import { agentIndicator, canvasIndicators } from '../utils/workspace/canvas-status'
import {
  focusedCompletionStatus,
  projectFocusedResources,
  type FocusedStatus,
} from '../utils/workspace/completion-focus'
import { mergeLiveResources, newerListings } from '../utils/workspace/live-resources'
import { RetryDelay } from '../utils/workspace/retry-delay'
import { orderedItems, useSidebarOrder } from '../composables/workspace/sidebar-order'
import { workingSet } from '../utils/workspace/working-set'
import { useDnd } from '../composables/workspace/dnd'
import { retainBackgrounds } from '../composables/workspace/backgrounds'
import { applyComposers } from '../composables/terminal/composers'
import { clearCaptureTrust } from '../composables/terminal/capture-trust'
import { hideMobileKeyboard } from '../composables/terminal/mobile-keyboard'
import { liveTerminalMetadata } from '../composables/terminal/terminal-metadata'
import { terminalReadFocus } from '../composables/terminal/terminal-read-focus'
import {
  acknowledgeTerminalMetadata,
  clearTerminals,
  hasLiveTerminal,
  retainTerminalMetadata,
} from '../composables/terminal/terminals'
import { closeTrustedPreview } from '../composables/files/trusted-preview'
import { applyContentFont, resetContentFont } from '../composables/settings/content-font'
import { defaultWindowSize } from '../../../shared/window-size'
import { noAutomation } from '../../../shared/automation'
import {
  isTerminalNode,
  type Canvas,
  type SharedState,
  type Connection,
  type Runtime,
  type RuntimeResource,
  type TerminalCanvasNode,
  type WindowSize,
} from '../api/types'
import { useEditsStore } from './edits'
import { useSessionStore } from './session'
import { useViewStore } from './view'

/** The connection fields that identify its endpoint; changing one invalidates its Runtimes' windows. */
export function connectionIdentity(connection: Connection) {
  return {
    transport: connection.transport,
    ...(connection.transport === 'ssh'
      ? {
          target: connection.target?.trim() || '',
          sshIdentityFile: connection.sshIdentityFile || '',
          sshKnownHostsFile: connection.sshKnownHostsFile || '',
        }
      : {}),
  }
}
/** What identifies a Runtime's endpoint; a rename or a CLI change keeps its live terminals. */
function runtimeIdentity(runtime: Runtime, connections: readonly Connection[]) {
  const connection = connections.find((item) => item.id === runtime.connectionId)
  return JSON.stringify([
    runtime.connectionId,
    runtime.runtime,
    runtime.herdrSession?.trim() || '',
    runtime.herdrSocket?.trim() || '',
    connection ? connectionIdentity(connection) : null,
  ])
}
export const windowKey = (window: { runtimeId: string; windowId: string }) =>
  `${window.runtimeId}/${window.windowId}`

/** The signed-in instance's shared state and the native windows discovered behind it. */
export const useWorkspaceStore = defineStore('workspace', () => {
  /** The latest complete server snapshot; undefined until the first one arrives. */
  const state = shallowRef<SharedState>()
  const connections = ref<Connection[]>([])
  const runtimes = computed(() => state.value?.runtimes ?? [])
  /** Shared canvases with this browser's unsaved note and layout edits applied. */
  const canvases = ref<Canvas[]>([])
  const windowSizes = ref<Record<string, WindowSize>>({})
  const settings = computed(() => state.value?.settings)
  /** Each system canvas has its own background. */
  const systemBackgrounds = computed(() => ({
    overview: state.value?.overviewBackground ?? null,
    'working-set': state.value?.workingSetBackground ?? null,
  }))

  const listedResources = ref<RuntimeResource[]>([])
  const rawResources = computed(() =>
    mergeLiveResources(listedResources.value, liveTerminalMetadata.value),
  )
  const focusedStatus = computed<FocusedStatus | undefined>((previous) =>
    focusedCompletionStatus(rawResources.value, terminalReadFocus.value, previous),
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
    orderedItems(connections.value, sidebarOrder.value.connections),
  )
  const orderedCanvases = computed(() => orderedItems(canvases.value, sidebarOrder.value.canvases))
  /** Runtime resources follow Connection order, then each Connection's Runtime order. */
  const resources = computed(() =>
    orderedConnections.value.flatMap((connection) =>
      runtimes.value
        .filter((runtime) => runtime.connectionId === connection.id)
        .flatMap((runtime) => {
          const resource = rawResources.value.find((item) => item.id === runtime.id)
          return resource ? projectFocusedResources([resource], focusedStatus.value) : []
        }),
    ),
  )
  const resourcesFresh = ref(false)
  const resourcesLoaded = ref(false)
  const loadFailure = shallowRef<unknown>()
  const refreshing = ref(false)
  const refreshedAt = ref(0)
  const visibility = useDocumentVisibility()
  const pageVisible = computed(() => visibility.value === 'visible')
  /** Attention animates only from a current listing on a visible page. */
  const freshStatuses = computed(() => resourcesFresh.value && pageVisible.value)
  const undiscoveredRuntimes = computed(() =>
    runtimes.value.filter((runtime) => !resources.value.some((item) => item.id === runtime.id)),
  )
  const pending = computed(() => !state.value || !resourcesLoaded.value)
  const discovered = computed(() => resourcesLoaded.value && !undiscoveredRuntimes.value.length)

  const allWindows = computed(() =>
    resources.value.flatMap((resource) => {
      const runtime = runtimes.value.find((item) => item.id === resource.id)
      const connection = connections.value.find((item) => item.id === runtime?.connectionId)
      if (!runtime || !connection) return []
      return resource.spaces.flatMap((space) =>
        space.windows.map((window) => ({
          connection,
          runtime,
          resource,
          runtimeId: runtime.id,
          space,
          window,
          key: `${runtime.id}/${space.id}/${window.id}`,
        })),
      )
    }),
  )
  /** Canvases holding each window, in sidebar order; live windows are also in Overview. */
  const canvasesByWindow = computed(() => {
    const result = new Map<string, { id: string; name: string }[]>(),
      overview = { id: 'overview', name: t('app.overview') }
    for (const { runtimeId, window } of allWindows.value)
      result.set(`${runtimeId}/${window.id}`, [overview])
    for (const canvas of orderedCanvases.value)
      for (const key of new Set(canvas.nodes.filter(isTerminalNode).map(windowKey))) {
        const list = result.get(key)
        if (list) list.push(canvas)
        else result.set(key, [canvas])
      }
    return result
  })
  /** Windows that some custom canvas already shows. */
  const placedWindows = computed(
    () =>
      new Set(
        canvases.value.flatMap((canvas) => canvas.nodes.filter(isTerminalNode).map(windowKey)),
      ),
  )
  /** Quieted terminals and canvases report nothing in summaries, as their cards already do. */
  const dnd = useDnd()
  const indicators = computed(() => {
    if (!discovered.value) return {}
    const assets = useViewStore().features.includes('assets')
    return canvasIndicators(
      canvases.value,
      resources.value,
      (node) => assets || node.type !== 'asset',
      { window: dnd.windowMuted, canvas: dnd.canvasMuted },
    )
  })
  // Recent settled windows age out of the working set without any other change.
  const clock = useNow({ scheduler: (update) => useIntervalFn(update, 30_000) })
  const workingSetEntries = computed(() =>
    discovered.value
      ? workingSet(
          resources.value,
          state.value?.windowReads || {},
          clock.value.getTime(),
          dnd.windowMuted,
        )
      : [],
  )
  const workingSetIndicator = computed(() =>
    agentIndicator(workingSetEntries.value, dnd.canvasMuted('working-set')),
  )

  function windowSize(node: Pick<TerminalCanvasNode, 'runtimeId' | 'windowId'>): WindowSize {
    return windowSizes.value[windowKey(node)] || defaultWindowSize
  }
  function resourceFor(node: Pick<TerminalCanvasNode, 'runtimeId' | 'spaceId' | 'windowId'>) {
    const connection = resources.value.find((item) => item.id === node.runtimeId)
    const space = connection?.spaces.find((item) => item.id === node.spaceId)
    // A window can move to another space while remaining on a canvas.
    const home =
      space?.windows.some((item) => item.id === node.windowId) === true
        ? space
        : connection?.spaces.find((item) =>
            item.windows.some((window) => window.id === node.windowId),
          )
    return {
      connection,
      space,
      window: home?.windows.find((item) => item.id === node.windowId),
      /** The space that holds the window now. */
      spaceId: home?.id || node.spaceId,
    }
  }
  function canvasName(id: string) {
    if (id === 'overview') return t('app.overview')
    if (id === 'working-set') return t('app.workingSet')
    return canvases.value.find((canvas) => canvas.id === id)?.name || t('app.canvas')
  }
  function windowCanvases(runtimeId: string, windowId: string) {
    return canvasesByWindow.value.get(`${runtimeId}/${windowId}`) || []
  }

  /** Fires after each applied snapshot, once canvases and sizes reflect it. */
  const applied = createEventHook<{ topologyChanged: boolean }>()
  const notified = createEventHook<unknown>()
  let stateEvents: ReturnType<typeof subscribeState> | undefined
  let resourceRequest: Promise<void> | undefined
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
    edits.adopt(snapshot.canvases)
    // Compare against the held snapshot before adopting this one: only an endpoint change clears
    // a Runtime's live terminals, and a rewritten Runtime name changes none.
    const changedRuntimes = runtimes.value
      .filter((previous) => {
        const next = snapshot.runtimes.find((runtime) => runtime.id === previous.id)
        return (
          next &&
          runtimeIdentity(previous, connections.value) !==
            runtimeIdentity(next, snapshot.connections)
        )
      })
      .map((runtime) => runtime.id)
    const connectionsChanged =
      JSON.stringify(connections.value) !== JSON.stringify(snapshot.connections)
    const runtimesChanged = JSON.stringify(runtimes.value) !== JSON.stringify(snapshot.runtimes)
    const topologyChanged = connectionsChanged || runtimesChanged
    // A hosted frontend also opens servers older than itself. What a snapshot lacks because its
    // server predates it is filled in here, once, so readers need no guard of their own: no
    // automation (before 0.7.0), no drafts (before 0.4.0, which had no composer).
    state.value = { ...snapshot, automation: snapshot.automation ?? noAutomation() }
    applyComposers(snapshot.composers ?? {})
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
          sizes[windowKey(node)] = {
            ...(sizes[windowKey(node)] || windowSize(node)),
            ...(patch.width === undefined ? {} : { width: patch.width }),
            ...(patch.height === undefined ? {} : { height: patch.height }),
          }
      }
    windowSizes.value = sizes
    connections.value = snapshot.connections
    retainTerminalMetadata(
      snapshot.runtimes.map((runtime) => runtime.id),
      changedRuntimes,
    )
    const noteDrafts = edits.noteDrafts(snapshot.canvases)
    canvases.value = snapshot.canvases.map((canvas) => ({
      ...canvas,
      nodes: canvas.nodes.map((node) => ({
        ...node,
        ...edits.pendingLayouts.get(canvas.id)?.get(node.id),
        ...(node.type === 'note' ? noteDrafts.get(node.id) : {}),
      })),
    }))
    edits.settle(canvases.value)
    if (topologyChanged) {
      resourcesFresh.value = false
      listedResources.value = listedResources.value.filter(
        (resource) =>
          !changedRuntimes.includes(resource.id) &&
          snapshot.runtimes.some((runtime) => runtime.id === resource.id),
      )
      if (resourcesLoaded.value) void refresh(true)
    }
    void applied.trigger({ topologyChanged })
  }
  async function sync() {
    const previous = state.value
    const snapshot = await api<SharedState>('/api/state')
    if (state.value !== previous && state.value?.instanceId !== snapshot.instanceId) return
    apply(snapshot)
  }

  /** An unreachable connection keeps the windows whose terminals are still connected. */
  function withLiveWindows(listing: RuntimeResource): RuntimeResource {
    if (!listing.error) return listing
    return {
      ...listing,
      spaces: (
        resources.value.find((previous) => previous.id === listing.id)?.spaces || []
      ).flatMap((space) => {
        const windows = space.windows.filter((window) => hasLiveTerminal(listing.id, window.id))
        return windows.length ? [{ ...space, windows }] : []
      }),
    }
  }
  /** Takes what the server listed, pushed or asked for, unless a later read of it is here. */
  function list(incoming: readonly RuntimeResource[]) {
    const news = newerListings(
      listedResources.value,
      incoming.filter((listing) => runtimes.value.some((runtime) => runtime.id === listing.id)),
    ).map(withLiveWindows)
    resourcesFresh.value = true
    refreshedAt.value = Date.now()
    if (news.length) {
      const merged = new Map(listedResources.value.map((listing) => [listing.id, listing]))
      for (const listing of news) merged.set(listing.id, listing)
      listedResources.value = runtimes.value.flatMap((runtime) => merged.get(runtime.id) ?? [])
      acknowledgeTerminalMetadata(news)
    }
    // Pushes alone can complete what a failed first read began.
    if (!undiscoveredRuntimes.value.length) {
      resourcesLoaded.value = true
      loadFailure.value = undefined
    }
  }
  /** Reads every connection once. A silent refresh follows one in flight and reports nothing. */
  async function refresh(silent = false): Promise<void> {
    if (resourceRequest) {
      if (silent) {
        readAgain = true
        return
      }
      await resourceRequest
      return refresh()
    }
    if (!state.value) return
    refreshing.value = !silent
    const context = apiContext()
    const configuration = JSON.stringify({
      connections: connections.value,
      runtimes: runtimes.value,
    })
    resourceRequest = (async () => {
      try {
        const body = await api<{ runtimes: RuntimeResource[] }>('/api/resources')
        if (
          configuration !==
          JSON.stringify({ connections: connections.value, runtimes: runtimes.value })
        )
          return
        resourcesLoaded.value = true
        loadFailure.value = undefined
        settleListing()
        list(body.runtimes)
      } catch (reason) {
        if (isCurrentApi(context)) {
          resourcesFresh.value = false
          retryListing()
          if (!resourcesLoaded.value || undiscoveredRuntimes.value.length)
            loadFailure.value = reason
          else if (!silent) notify.error(reason)
        }
      } finally {
        if (isCurrentApi(context)) {
          refreshing.value = false
          resourceRequest = undefined
          const again =
            readAgain ||
            configuration !==
              JSON.stringify({ connections: connections.value, runtimes: runtimes.value })
          readAgain = false
          if (again) void refresh(true)
        }
      }
    })()
    return resourceRequest
  }
  /** After a change the server made on request: take its snapshot, then rediscover windows. */
  async function reload() {
    await sync()
    await refresh()
  }
  function listen() {
    stateEvents?.close()
    const session = useSessionStore()
    stateEvents = subscribeState({
      // All of it is sent again, perhaps by a restarted server with a clock of its own.
      connected() {
        listedResources.value = listedResources.value.map((listing) => ({ ...listing, readAt: 0 }))
      },
      disconnected() {
        resourcesFresh.value = false
      },
      state: (snapshot) => apply(snapshot as SharedState),
      resources: (listing) => list([listing as RuntimeResource]),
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
    closeTrustedPreview()
    clearCaptureTrust()
    clearTerminals()
    hideMobileKeyboard()
    resetContentFont()
    state.value = undefined
    connections.value = []
    canvases.value = []
    windowSizes.value = {}
    listedResources.value = []
    resourcesFresh.value = false
    resourcesLoaded.value = false
    loadFailure.value = undefined
    refreshing.value = false
    refreshedAt.value = 0
    resourceRequest = undefined
    readAgain = false
    settleListing()
  }

  return {
    state,
    connections,
    runtimes,
    canvases,
    windowSizes,
    settings,
    systemBackgrounds,
    listedResources,
    rawResources,
    resources,
    orderedConnections,
    orderedCanvases,
    sidebarOrder,
    rememberSidebarOrder,
    resourcesLoaded,
    loadFailure,
    refreshing,
    refreshedAt,
    pageVisible,
    freshStatuses,
    undiscoveredRuntimes,
    pending,
    discovered,
    allWindows,
    placedWindows,
    indicators,
    workingSetEntries,
    workingSetIndicator,
    windowSize,
    resourceFor,
    windowCanvases,
    canvasName,
    onApplied: applied.on,
    onNotification: notified.on,
    apply,
    sync,
    refresh,
    reload,
    load,
    reset,
  }
})
