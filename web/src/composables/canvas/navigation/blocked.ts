import type { CanvasScene } from '../scene/scene.ts'

/** Something else has the user's input: the canvas takes no gesture until it is gone. */
export function gesturesBlocked({ workspace, shell, focus, minimapOpen }: CanvasScene) {
  return (
    workspace.pending ||
    shell.menu === 'display' ||
    minimapOpen.value ||
    shell.modalOpen ||
    focus.maximized.value ||
    shell.sidebarOpen ||
    (shell.mobile && shell.connectionsOpen)
  )
}
