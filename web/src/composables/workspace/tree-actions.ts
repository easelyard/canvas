// What a connection tree offers on its rows, shared by the connections panel and the window
// picker: a runtime makes a space, a space makes a tab in it or is renamed or closed, a terminal
// is renamed or closed. One implementation, so a tree behaves alike wherever it shows.
import { useCanvasScene } from '../canvas/scene/scene.ts'

export function useTreeActions() {
  const { windows } = useCanvasScene()
  return {
    newSpace: (runtimeId: string) => windows.createSpace(runtimeId),
    newWindow: (runtimeId: string, nativeSpaceId: string) =>
      windows.createWindow(runtimeId, nativeSpaceId),
    renameSpace: (runtimeId: string, nativeSpaceId: string) =>
      windows.editSpace(runtimeId, nativeSpaceId, 'rename'),
    closeSpace: (runtimeId: string, nativeSpaceId: string) =>
      windows.editSpace(runtimeId, nativeSpaceId, 'close'),
    renameWindow: (window: { terminalId: string }) => windows.editWindow(window, 'rename'),
    closeWindow: (window: { terminalId: string }) => windows.editWindow(window, 'close'),
  }
}
