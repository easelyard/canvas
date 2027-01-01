import type { ComputedRef, Ref, ShallowRef } from 'vue'
import { runtimeIdentity } from '../../../../shared/connection-endpoint.ts'
import type { StateEventHandlers, StateSubscription } from '../../api/state-subscription.ts'
import type { Connection, Runtime, RuntimeSnapshot, SharedState } from '../../api/types.ts'

const PAGE_RETURN_STALE_MS = 20_000

interface WorkspaceTopologyRefs {
  state: ShallowRef<SharedState | undefined>
  connections: ComputedRef<Connection[]>
  runtimes: ComputedRef<Runtime[]>
  listedTopology: Ref<RuntimeSnapshot[]>
  topologyFresh: Ref<boolean>
  topologyLoaded: Ref<boolean>
  loadFailure: ShallowRef<unknown>
  refreshing: Ref<boolean>
  discovered: ComputedRef<boolean>
}

interface WorkspaceTopologyDeps<Context> {
  refs: WorkspaceTopologyRefs
  context(): Context
  isCurrent(context: Context): boolean
  requireCurrent(context: Context): void
  fetchState(context: Context): Promise<SharedState>
  postTopologyRefresh(context: Context): Promise<void>
  fetchRuntimeTopology(runtimeId: string, context: Context): Promise<RuntimeSnapshot>
  subscribe(handlers: StateEventHandlers): StateSubscription
  apply(snapshot: SharedState): void
  list(incoming: readonly RuntimeSnapshot[]): void
  resetDevices(): void
  clearPageKey(): void
  setDevices(event: Parameters<StateEventHandlers['devices']>[0]): void
  setAccount(username: string): void
  notifyEvent(event: unknown): void
  verifySession(): void | Promise<void>
  notifyError(reason: unknown): void
  /** The workspace stream began: disconnected windows make one silent attempt. */
  streamConnected?(): void
  staleVisibilityMs?: number
}

/**
 * Coordinates workspace state sync, SSE-first topology discovery, targeted single-runtime reads,
 * and visibility-return recovery without blocking startup or siblings on a hung runtime.
 */
export function createWorkspaceTopology<Context>(deps: WorkspaceTopologyDeps<Context>) {
  const { refs } = deps
  const staleVisibilityMs = deps.staleVisibilityMs ?? PAGE_RETURN_STALE_MS
  let stateEvents: StateSubscription | undefined
  let activeRefreshes = 0
  /** Bumped whenever the stream is re-established and held listings are forgotten. */
  let topologyEpoch = 0

  function identityOf(runtimeId: string) {
    const runtime = refs.runtimes.value.find((item) => item.id === runtimeId)
    if (!runtime) return
    const connection = refs.connections.value.find((item) => item.id === runtime.connectionId)
    return runtimeIdentity(runtime, connection)
  }

  async function sync() {
    const context = deps.context()
    const previous = refs.state.value
    const snapshot = await deps.fetchState(context)
    if (!deps.isCurrent(context)) return
    if (refs.state.value !== previous && refs.state.value?.instanceId !== snapshot.instanceId)
      return
    deps.apply(snapshot)
  }

  async function refresh(silent = false): Promise<void> {
    if (!refs.state.value) return
    const context = deps.context()
    if (!silent) {
      refs.loadFailure.value = undefined
      activeRefreshes++
      refs.refreshing.value = true
    }
    stateEvents?.ensureLive()
    try {
      await deps.postTopologyRefresh(context)
    } catch (reason) {
      if (deps.isCurrent(context)) {
        if (!refs.discovered.value) refs.loadFailure.value = reason
        else if (!silent) deps.notifyError(reason)
      }
    } finally {
      if (!silent && deps.isCurrent(context)) {
        activeRefreshes = Math.max(0, activeRefreshes - 1)
        refs.refreshing.value = activeRefreshes > 0
      }
    }
  }

  async function refreshRuntime(runtimeId: string, silent = false): Promise<void> {
    if (!refs.state.value) return
    const context = deps.context()
    const requested = identityOf(runtimeId)
    if (!requested) return
    const epoch = topologyEpoch
    const instance = refs.state.value?.instanceId
    try {
      const listing = await deps.fetchRuntimeTopology(runtimeId, context)
      if (
        !deps.isCurrent(context) ||
        epoch !== topologyEpoch ||
        refs.state.value?.instanceId !== instance ||
        identityOf(runtimeId) !== requested
      )
        return
      deps.list([listing])
    } catch (reason) {
      if (deps.isCurrent(context) && !silent) deps.notifyError(reason)
    }
  }

  /** After a change the server made on request: take its snapshot; watchers push runtime updates. */
  async function reload() {
    await sync()
  }

  function listen() {
    stateEvents?.close()
    deps.resetDevices()
    const context = deps.context()
    // Activation or sign-in has just checked the session; only a reconnected stream checks again.
    let checked = true
    stateEvents = deps.subscribe({
      // All of it is sent again, perhaps by a restarted server with a clock of its own. That server
      // may also be another version, which decides whether the workspace stays.
      async connected() {
        if (!deps.isCurrent(context)) return
        refs.loadFailure.value = undefined
        if (checked) checked = false
        else await deps.verifySession()
        if (!deps.isCurrent(context)) return
        refs.listedTopology.value = refs.listedTopology.value.map((listing) => ({
          ...listing,
          readAt: 0,
          revision: 0,
        }))
        topologyEpoch++
        deps.streamConnected?.()
      },
      disconnected() {
        checked = false
        deps.clearPageKey()
        refs.topologyFresh.value = false
      },
      failed(reason) {
        if (!refs.discovered.value) refs.loadFailure.value = reason
      },
      devices: deps.setDevices,
      state: (snapshot) => deps.apply(snapshot as SharedState),
      topology: (listing) => deps.list([listing as RuntimeSnapshot]),
      account: deps.setAccount,
      notification: deps.notifyEvent,
    })
  }

  async function load() {
    const context = deps.context()
    refs.loadFailure.value = undefined
    try {
      await sync()
      deps.requireCurrent(context)
      refs.topologyLoaded.value = true
      listen()
    } catch (reason) {
      if (deps.isCurrent(context)) refs.loadFailure.value = reason
    }
  }

  /** On tab return: reconnect if the stream went stale, otherwise wake watchers on the live stream. */
  function onPageReturn() {
    if (!refs.state.value) return
    if (stateEvents?.ensureLive(staleVisibilityMs)) void refresh(true)
  }

  function cancel() {
    stateEvents?.close()
    stateEvents = undefined
    activeRefreshes = 0
  }

  return {
    sync,
    refresh,
    refreshRuntime,
    reload,
    load,
    onPageReturn,
    cancel,
  }
}
