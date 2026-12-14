import { useI18n } from 'vue-i18n'
import { api, apiContext, isCurrentApi, segment } from '../../../api/api.ts'
import { notify } from '../../notify.ts'
import { windowLabel } from '../../../utils/workspace/window-title.ts'
import type { CardRemovalResponse } from '../../../../../shared/card-removal.ts'
import type { Canvas, TerminalCanvasNode } from '../../../api/types.ts'
import type { CanvasScene } from './scene.ts'
import { assetLabel } from '../../files/assets.ts'

type WindowRef = Pick<TerminalCanvasNode, 'runtimeId' | 'spaceId' | 'windowId'>

/** What a card's controls do: maximize, remove, its canvases and a window's scan. */
export function useCardActions(scene: CanvasScene) {
  const { workspace, edits, shell } = scene
  const { t } = useI18n()

  const scan = (node: WindowRef) => {
    const { window, spaceId } = workspace.resourceFor(node)
    shell.connectionsOpen = false
    scene.dialogs.scan({
      runtimeId: node.runtimeId,
      spaceId,
      windowId: node.windowId,
      name: window ? windowLabel(window) : t('app.window'),
    })
  }
  /** Remove a card from this canvas, offering to undo until the server forgets it. */
  async function remove(id: string) {
    const canvas = scene.canvas.value
    const node = canvas?.nodes.find((node) => node.id === id)
    if (!canvas || !node) return
    const context = apiContext()
    const removal = scene.removalUndo.begin(canvas.id, node, context)
    if (!removal) return
    let offered = false
    try {
      if (!(await edits.flushNotes(canvas.id)) || !isCurrentApi(context)) return
      await edits.flushLayout(canvas.id)
      const saved = workspace.canvases
        .find((item) => item.id === canvas.id)
        ?.nodes.find((node) => node.id === id)
      if (!isCurrentApi(context) || !saved) return
      const name =
        saved.type === 'terminal'
          ? workspace.resourceFor(saved).window?.name || t('app.window')
          : saved.type === 'asset'
            ? assetLabel(saved.asset)
            : saved.title || t('app.note')
      const started = performance.now()
      const result = await api<CardRemovalResponse<Canvas>>(
        `/api/canvases/${segment(canvas.id)}/nodes/${segment(id)}`,
        { method: 'DELETE' },
        context,
      )
      if (!isCurrentApi(context)) return
      edits.discard(canvas.id, id)
      scene.removalUndo.offer(removal, result.undo, started, name, result.lastReference)
      offered = true
      await workspace.sync()
    } catch (reason) {
      if (isCurrentApi(context)) notify.error(reason)
    } finally {
      if (!offered) scene.removalUndo.release(removal)
    }
  }

  function terminalAction(action: string, id: string) {
    const node = scene.graph.terminalOf(id) || scene.focus.terminal.value
    if (!node) return
    // A window's own actions (scan, canvases, rename, close) run from useWindowActions.
    if (action === 'remove') void remove(id)
    else if (action === 'unfocus') void scene.focus.closeTerminal()
    else if (action === 'focus') {
      if (scene.paging.active.value) scene.paging.showWindow(node)
      scene.camera.queueResize()
      scene.focus.maximizeTerminal(node)
    }
  }
  function cardAction(action: string, id: string) {
    if (action === 'settings') scene.dialogs.settings()
    else if (action === 'remove') void remove(id)
    else if (action === 'unfocus') void scene.focus.closeCard()
    else if (action === 'focus') {
      scene.menus.canvas.value = false
      scene.focus.maximizeCard(id)
    } else if (action === 'canvases') {
      const canvas = scene.canvas.value,
        node = canvas?.nodes.find((item) => item.id === id)
      if (canvas && node && node.type !== 'terminal')
        scene.dialogs.canvasMembership({
          target: {
            kind: 'card',
            canvasId: canvas.id,
            nodeId: node.id,
            ...(node.type === 'asset' ? { assetId: node.assetId } : {}),
          },
        })
    }
  }

  return { terminalAction, cardAction, remove, scan }
}
export type CardActions = ReturnType<typeof useCardActions>
