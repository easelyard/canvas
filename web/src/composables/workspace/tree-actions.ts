// What a connection tree offers on its rows, shared by the connections panel and the window
// picker: a connection makes a space, a space makes a tab in it or is renamed or closed, a
// terminal is renamed or closed. One implementation, so a tree behaves alike wherever it shows.
import { useCanvasScene } from '../canvas/scene/scene'

export function useTreeActions() {
  const scene = useCanvasScene()
  const resource = (sourceId: string) =>
    scene.workspace.resources.find((item) => item.id === sourceId)
  return {
    newSpace: (sourceId: string) => scene.windows.createSpace(sourceId),
    newTab: (sourceId: string, spaceId: string) => scene.windows.createTab(sourceId, spaceId),
    renameSpace(sourceId: string, spaceId: string) {
      const source = resource(sourceId)
      if (source) scene.windows.editSpace(source, spaceId, 'rename')
    },
    closeSpace(sourceId: string, spaceId: string) {
      const source = resource(sourceId)
      if (source) scene.windows.editSpace(source, spaceId, 'close')
    },
    renameWindow(window: { sourceId: string; spaceId: string; windowId: string }) {
      scene.windows.editWindow(window, 'rename')
    },
    closeWindow(window: { sourceId: string; spaceId: string; windowId: string }) {
      scene.windows.editWindow(window, 'close')
    },
  }
}
