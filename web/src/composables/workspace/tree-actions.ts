// What a connection tree offers on its rows, shared by the connections panel and the window
// picker: a runtime makes a space, a space makes a tab in it or is renamed or closed, a terminal
// is renamed or closed. One implementation, so a tree behaves alike wherever it shows.
import { useCanvasScene } from '../canvas/scene/scene.ts'

export function useTreeActions() {
  const scene = useCanvasScene()
  const resource = (runtimeId: string) =>
    scene.workspace.resources.find((item) => item.id === runtimeId)
  return {
    newSpace: (runtimeId: string) => scene.windows.createSpace(runtimeId),
    newWindow: (runtimeId: string, spaceId: string) =>
      scene.windows.createWindow(runtimeId, spaceId),
    renameSpace(runtimeId: string, spaceId: string) {
      const runtime = resource(runtimeId)
      if (runtime) scene.windows.editSpace(runtime, spaceId, 'rename')
    },
    closeSpace(runtimeId: string, spaceId: string) {
      const runtime = resource(runtimeId)
      if (runtime) scene.windows.editSpace(runtime, spaceId, 'close')
    },
    renameWindow(window: { runtimeId: string; spaceId: string; windowId: string }) {
      scene.windows.editWindow(window, 'rename')
    },
    closeWindow(window: { runtimeId: string; spaceId: string; windowId: string }) {
      scene.windows.editWindow(window, 'close')
    },
  }
}
