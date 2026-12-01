// Where a connection's window is now, as every list names it: a window that is listed, its
// connection alone, or a connection that is gone.
import { useWorkspaceStore } from '../../stores/workspace'

export type WindowPlace =
  | { kind: 'removed'; sourceId: string }
  | { kind: 'connection'; sourceId: string; name: string }
  | { kind: 'terminal'; sourceId: string; windowId: string; name: string; window: string }

export function useWindowPlace() {
  const workspace = useWorkspaceStore()
  return function place(sourceId: string, windowId?: string): WindowPlace {
    const source = workspace.state?.sources.find((item) => item.id === sourceId)
    if (!source) return { kind: 'removed', sourceId }
    const window =
      windowId &&
      workspace.resources
        .find((item) => item.id === sourceId)
        ?.spaces.flatMap((space) => space.windows)
        .find((item) => item.id === windowId)
    return window
      ? { kind: 'terminal', sourceId, windowId: window.id, name: source.name, window: window.name }
      : { kind: 'connection', sourceId, name: source.name }
  }
}
