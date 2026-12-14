import { watch } from 'vue'
import { activeInstance } from '../instances/instances.ts'
import { pruneCanvasLocations } from '../../utils/local-preferences.ts'
import { pruneCardZooms } from '../../utils/canvas/card-zoom.ts'
import { pruneFileViews } from '../files/file-view.ts'
import { pruneNoteScrolls } from '../notes/note-scroll.ts'
import { pruneCaptureViews } from '../terminal/capture.ts'
import {
  pruneTerminalPreferences,
  terminalIdentityKey,
} from '../../utils/terminal/terminal-identity.ts'
import { useWorkspaceStore } from '../../stores/workspace.ts'

/**
 * Browser-local reading preferences are removed when their card or native window is
 * authoritatively gone: never because of a note edit, a view filter or a connection outage.
 * Cards with a pending undo keep theirs until its deadline (`retained`).
 */
export function usePreferencePruning(retained: () => ReadonlySet<string> | undefined) {
  const workspace = useWorkspaceStore()
  function pruneCards() {
    const state = workspace.state
    if (!state) return
    const instance = activeInstance.value.id
    pruneFileViews(instance, state.canvases, undefined, retained())
    pruneCardZooms(instance, state.canvases, undefined, retained())
    pruneNoteScrolls(instance, state.canvases, undefined, retained())
    pruneCanvasLocations(instance, state.canvases)
  }
  watch(
    () =>
      workspace.state &&
      JSON.stringify(
        workspace.state.canvases.map((canvas) => [
          canvas.id,
          canvas.nodes.map((node) => [node.id, node.type]),
        ]),
      ),
    pruneCards,
    { flush: 'sync', immediate: true },
  )
  watch(
    () => {
      const state = workspace.state
      if (!state) return
      const connections = new Map(
        state.connections.map((connection) => [connection.id, connection]),
      )
      return JSON.stringify([
        state.runtimes.flatMap((runtime) => {
          const connection = connections.get(runtime.connectionId)
          return connection
            ? [terminalIdentityKey(activeInstance.value.id, connection, runtime.id, '')]
            : []
        }),
        workspace.listedResources.map((resource) => [
          resource.id,
          resource.status,
          !!resource.error,
          resource.spaces.flatMap((space) => space.windows.map((window) => window.id)),
        ]),
      ])
    },
    () => {
      const state = workspace.state
      if (!state) return
      const instance = activeInstance.value.id
      pruneTerminalPreferences(
        instance,
        state.connections,
        state.runtimes,
        workspace.listedResources,
      )
      pruneCaptureViews(instance, state.runtimes, workspace.listedResources)
    },
  )
  return { pruneCards }
}
