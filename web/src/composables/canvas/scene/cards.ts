import type { TerminalRef } from '../../../../../shared/ids.ts'
import { useI18n } from 'vue-i18n'
import { api, apiContext, isCurrentApi, segment } from '../../../api/api.ts'
import { notify } from '../../notify.ts'
import { windowLabel } from '../../../utils/workspace/window-title.ts'
import type { CardRemovalResponse } from '../../../../../shared/card-removal.ts'
import type { Canvas } from '../../../api/types.ts'
import type { CanvasScene } from './scene.ts'
import { chooseCanvases } from '../../workspace/dialogs.ts'
import { assetLabel } from '../../files/assets.ts'

/** What a card's controls do: maximize, restore, remove, its canvases and a window's scan. */
export function useCardActions(scene: CanvasScene) {
  const { workspace, edits, shell } = scene
  const { t } = useI18n()

  const scan = (node: TerminalRef) => {
    const window = workspace.terminalFor(node.terminalId)?.window
    shell.connectionsOpen = false
    scene.dialogs.scan({
      terminalId: node.terminalId,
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
          ? workspace.terminalFor(saved.id)?.window.name || t('app.window')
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

  /** Show a card over the canvas; a terminal may be asked to show one of its panes. */
  function maximize(id: string, paneId?: string) {
    const terminal = scene.graph.terminalOf(id)
    if (terminal) {
      if (scene.paging.active.value) scene.paging.showWindow(terminal)
      scene.camera.queueResize()
      scene.focus.maximizeTerminal(terminal, paneId)
    } else {
      scene.menus.canvas.value = false
      scene.focus.maximizeCard(id)
    }
    scene.presence.activity(id)
  }
  /** Return the maximized card to the canvas. */
  const restore = () =>
    scene.focus.terminal.value ? scene.focus.restoreTerminal() : scene.focus.restoreCard()
  /** Offer the canvases a note or a file is on; a window's own are among its actions. */
  function canvases(nodeId: string) {
    const canvasId = scene.canvas.value?.id
    if (canvasId) void chooseCanvases({ kind: 'card', canvasId, nodeId })
  }

  return { maximize, restore, canvases, remove, scan }
}
export type CardActions = ReturnType<typeof useCardActions>
