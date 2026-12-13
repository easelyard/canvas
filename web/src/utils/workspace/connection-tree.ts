import { windowVisualState } from './canvas-status'
import { connectionAddress } from './connection-display'
import { windowLabel } from './window-title'
import type {
  Connection,
  ProgramStatus,
  Runtime,
  RuntimeResource,
  SpaceResource,
  WindowResource,
} from '../../api/types'

// The Connections panel's tree, narrowed to what a search asks for. A name match keeps the whole
// branch below it; a lower match keeps only the path to it, so one window never drags its
// siblings in. Nothing here touches the user's expansion sets.

export interface ConnectionTreeWindow {
  window: WindowResource
  /** What its dot shows: a quieted window reports nothing, and an offline listing knows nothing. */
  status: ProgramStatus
}

export interface ConnectionTreeSpace {
  space: SpaceResource
  windows: ConnectionTreeWindow[]
}

export interface ConnectionTreeRuntime {
  runtime: Runtime
  /** Its listing, when it has answered. */
  resource?: RuntimeResource
  spaces: ConnectionTreeSpace[]
}

export interface ConnectionTreeConnection {
  connection: Connection
  runtimes: ConnectionTreeRuntime[]
}

/**
 * The tree a query leaves: connections whose name or address matches show every branch, otherwise
 * only the runtimes, spaces and windows whose own names (or a window's label) match. An empty
 * query leaves the whole tree.
 */
export function filterConnectionTree(
  connections: readonly Connection[],
  runtimes: readonly Runtime[],
  resources: readonly RuntimeResource[],
  query: string,
  masked: (runtimeId: string, windowId: string) => boolean = () => false,
): ConnectionTreeConnection[] {
  const needle = query.trim().toLowerCase()
  const matches = (value: string) => value.toLowerCase().includes(needle)
  const shown = (listing: RuntimeResource, window: WindowResource): ConnectionTreeWindow => ({
    window,
    status: windowVisualState(listing, window, true, masked(listing.id, window.id)).status,
  })
  const resourceOf = (runtime: Runtime) => resources.find((resource) => resource.id === runtime.id)
  function runtimeBranch(runtime: Runtime, whole: boolean): ConnectionTreeRuntime | undefined {
    const resource = resourceOf(runtime)
    if (whole)
      return {
        runtime,
        ...(resource ? { resource } : {}),
        spaces: resource
          ? resource.spaces.map((space) => ({
              space,
              windows: space.windows.map((window) => shown(resource, window)),
            }))
          : [],
      }
    const named = matches(runtime.name)
    if (!resource) return named ? { runtime, spaces: [] } : undefined
    const spaces = resource.spaces.flatMap((space): ConnectionTreeSpace[] => {
      if (named || matches(space.name))
        return [{ space, windows: space.windows.map((window) => shown(resource, window)) }]
      const windows = space.windows
        .filter((window) => matches(windowLabel(window)))
        .map((window) => shown(resource, window))
      return windows.length ? [{ space, windows }] : []
    })
    if (!spaces.length && !named) return undefined
    return { runtime, resource, spaces }
  }
  return connections.flatMap((connection): ConnectionTreeConnection[] => {
    const whole = matches(connection.name) || matches(connectionAddress(connection))
    const branches = runtimes
      .filter((runtime) => runtime.connectionId === connection.id)
      .flatMap((runtime) => runtimeBranch(runtime, whole) ?? [])
    return whole || branches.length ? [{ connection, runtimes: branches }] : []
  })
}
