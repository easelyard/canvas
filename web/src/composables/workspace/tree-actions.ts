// What a connection tree offers on its rows, shared by the connections panel and the window
// picker: a runtime makes a space, a space makes a tab in it or is renamed or closed, a terminal
// is renamed or closed. One implementation, so a tree behaves alike wherever it shows.
import { useCanvasScene } from '../canvas/scene/scene.ts'

export function useTreeActions() {
  const scene = useCanvasScene()
  const listing = (runtimeId: string) =>
    scene.workspace.topology.find((item) => item.id === runtimeId)
  return {
    newSpace: (runtimeId: string) => scene.windows.createSpace(runtimeId),
    newWindow: (runtimeId: string, nativeSpaceId: string) =>
      scene.windows.createWindow(runtimeId, nativeSpaceId),
    renameSpace(runtimeId: string, nativeSpaceId: string) {
      const runtime = listing(runtimeId)
      if (runtime) scene.windows.editSpace(runtime, nativeSpaceId, 'rename')
    },
    closeSpace(runtimeId: string, nativeSpaceId: string) {
      const runtime = listing(runtimeId)
      if (runtime) scene.windows.editSpace(runtime, nativeSpaceId, 'close')
    },
    renameWindow(window: { terminalId: string }) {
      scene.windows.editWindow(window, 'rename')
    },
    closeWindow(window: { terminalId: string }) {
      scene.windows.editWindow(window, 'close')
    },
  }
}
