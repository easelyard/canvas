import type { TerminalRef } from '../../../../../shared/ids.ts'
import { nextTick, reactive, shallowRef } from 'vue'
import { useEventListener } from '@vueuse/core'
import { useI18n } from 'vue-i18n'
import { segment, write } from '../../../api/api.ts'
import { notify } from '../../notify.ts'
import { confirmAction } from '../../dialogs.ts'
import { addWindows } from '../../workspace/dialogs.ts'
import type { Canvas, TerminalCanvasNode } from '../../../api/types.ts'
import type { CanvasScene } from './scene.ts'

/** Where a new window's card goes when it is created from a card on a custom canvas. */
export interface WindowDestination {
  canvasId: string
  anchor: TerminalCanvasNode
  /** The maximized window the new window was created from; it takes its place. */
  focusedId?: string
  /** The native result, kept so retrying a failed canvas write cannot create another window. */
  created?: TerminalCanvasNode
}
const runtimePath = (runtimeId: string) => `/api/runtimes/${segment(runtimeId)}`
function requestTerminal(
  runtimeId: string,
  nativeSpaceId: string | undefined,
  name: string | undefined,
  referenceTerminalId: string | undefined,
) {
  return write<{ terminalId: string }>(
    `${runtimePath(runtimeId)}/spaces${nativeSpaceId ? `/${segment(nativeSpaceId)}/terminals` : ''}`,
    'POST',
    { ...(name?.trim() ? { name: name.trim() } : {}), referenceTerminalId },
  )
}

type MenuT = ReturnType<typeof useI18n>['t']

/** The first gap to the right of the anchor card, on its row. */
function freeSlot(canvasId: string, anchor: TerminalCanvasNode, canvases: Canvas[]) {
  let x = anchor.x + anchor.width + 24
  const occupied = canvases.find((canvas) => canvas.id === canvasId)?.nodes || []
  for (const node of [...occupied].sort((a, b) => a.x - b.x))
    if (
      node.y < anchor.y + anchor.height &&
      node.y + node.height > anchor.y &&
      node.x < x + anchor.width + 24 &&
      node.x + node.width + 24 > x
    )
      x = node.x + node.width + 24
  return { x, y: anchor.y, width: anchor.width, height: anchor.height }
}

function editSpaceDialog(
  workspace: CanvasScene['workspace'],
  t: MenuT,
  runtimeId: string,
  nativeSpaceId: string,
  operation: 'rename' | 'close',
) {
  const listing = workspace.topology.find((item) => item.id === runtimeId)
  if (!listing) return
  const space = listing.spaces.find((item) => item.id === nativeSpaceId)
  const runtime = workspace.runtimes.find((item) => item.id === runtimeId)
  const machine = workspace.connections.find((item) => item.id === runtime?.connectionId)
  const rename = operation === 'rename'
  void confirmAction({
    title: t(rename ? 'app.renameSpace' : 'app.closeSpace'),
    description: rename
      ? [machine?.name, runtime?.name ?? listing.name].filter(Boolean).join(' / ')
      : t('app.closeSpaceDescription', { name: space?.name || '' }),
    label: rename ? t('app.name') : undefined,
    value: rename ? space?.name : undefined,
    danger: !rename,
    button: t(rename ? 'app.renameSpace' : 'app.closeSpace'),
    submit: async (name) => {
      await write(
        `${runtimePath(runtimeId)}/spaces/${segment(nativeSpaceId)}`,
        rename ? 'PATCH' : 'DELETE',
        { ...(rename ? { name } : {}) },
      )
      await workspace.refresh()
    },
  })
}

function editWindowDialog(
  workspace: CanvasScene['workspace'],
  t: MenuT,
  terminalId: string,
  operation: 'rename' | 'close',
) {
  const found = workspace.terminalFor(terminalId)
  if (!found) return
  const { runtime, space, window } = found
  const rename = operation === 'rename'
  void confirmAction({
    title: t(rename ? 'app.renameWindow' : 'app.closeWindow'),
    description: rename
      ? `${runtime?.name || ''} / ${space?.name || ''}`
      : t('app.closeWindowDescription', { name: window?.name || '' }),
    label: rename ? t('app.windowName') : undefined,
    value: rename ? window?.name : undefined,
    danger: !rename,
    button: t(rename ? 'app.renameWindow' : 'app.closeWindow'),
    submit: async (name) => {
      await write(`/api/terminals/${segment(terminalId)}`, rename ? 'PATCH' : 'DELETE', {
        ...(rename ? { name } : {}),
      })
      await workspace.refresh()
    },
  })
}

/** Add a note at the centre of the view and start typing in it. */
async function addNoteOnCanvas(scene: CanvasScene, creating: Set<string>, t: MenuT) {
  if (!(await scene.layout.leave())) return
  const canvas = scene.canvas.value
  if (!canvas || creating.has('note')) return
  creating.add('note')
  const viewport = scene.camera.view(),
    frame = scene.paging.frame() || { width: 800, height: 600 }
  try {
    const previous = new Set(canvas.nodes.map((node) => node.id))
    const result = await write<Canvas>(`/api/canvases/${segment(canvas.id)}/notes`, 'POST', {
      x: Math.round((frame.width / 2 - viewport.x) / viewport.zoom - 160),
      y: Math.round((frame.height / 2 - viewport.y) / viewport.zoom - 120),
      title: t('panels.note.name'),
    })
    await scene.workspace.sync()
    const added = result.nodes.find((node) => !previous.has(node.id))
    if (!added || scene.route.canvasId.value !== canvas.id) return
    if (scene.shell.mobile) {
      scene.focus.maximize(added)
      return
    }
    await nextTick()
    scene.graph.select(added.id)
    scene.focus.requestFocus({ kind: 'note', id: added.id }, 'canvas')
  } catch (reason) {
    notify.error(reason)
  } finally {
    creating.delete('note')
  }
}

/** Ask for an optional name for a new window, then create it. */
function nameWindowDialog(
  workspace: CanvasScene['workspace'],
  t: MenuT,
  runtimeId: string,
  nativeSpaceId: string,
  destination: WindowDestination | undefined,
  create: (
    runtimeId: string,
    nativeSpaceId?: string,
    name?: string,
    destination?: WindowDestination,
  ) => Promise<void>,
) {
  const listing = workspace.topology.find((item) => item.id === runtimeId)
  const runtime = workspace.runtimes.find((item) => item.id === runtimeId)
  const connection = workspace.connections.find((item) => item.id === runtime?.connectionId)
  return confirmAction({
    title: t('app.newWindow'),
    description: [
      connection?.name,
      runtime?.name,
      listing?.spaces.find((space) => space.id === nativeSpaceId)?.name,
    ]
      .filter(Boolean)
      .join(' / '),
    label: t('app.name'),
    optional: true,
    button: t('app.newWindow'),
    submit: (name) => create(runtimeId, nativeSpaceId, name, destination),
  })
}

/** Native spaces and windows: creating them, and bringing a new one into view. */
export function useCanvasWindows(scene: CanvasScene) {
  const { workspace, shell } = scene
  const { t } = useI18n()
  /** Creations in flight, by `creationId`; their controls show progress and ignore repeats. */
  const creating = reactive(new Set<string>())
  /** The window just created here, until it is shown and its focus is requested. */
  const pendingCreated = shallowRef<TerminalRef>()
  let intent = 0
  /** The last window used in Overview; a new space is created beside its space. */
  let lastInteraction: string | undefined

  const creationId = (runtimeId: string, nativeSpaceId?: string) =>
    nativeSpaceId ? `create-window:${runtimeId}:${nativeSpaceId}` : `create-space:${runtimeId}`
  function cancelReveal() {
    intent++
    pendingCreated.value = undefined
  }
  function remember(interaction: string | undefined) {
    if (interaction) lastInteraction = interaction
  }

  async function placeCreated(origin: string, destination: WindowDestination, terminalId: string) {
    destination.created ||= {
      type: 'terminal',
      id: terminalId,
      ...freeSlot(origin, destination.anchor, workspace.canvases),
    }
    await write(`/api/canvases/${segment(origin)}/nodes`, 'POST', {
      nodes: [destination.created],
    })
    await workspace.sync()
  }
  const editSpace = (runtimeId: string, nativeSpaceId: string, operation: 'rename' | 'close') =>
    editSpaceDialog(workspace, t, runtimeId, nativeSpaceId, operation)
  const editWindow = (node: { terminalId: string }, operation: 'rename' | 'close') =>
    editWindowDialog(workspace, t, node.terminalId, operation)
  const addNote = () => addNoteOnCanvas(scene, creating, t)
  const stillWanted = (
    started: number,
    origin: string,
    destination: WindowDestination | undefined,
    pageBefore: string | undefined,
  ) => {
    if (started !== intent || origin !== scene.route.canvasId.value) return false
    if (destination) return scene.focus.terminal.value?.id === destination.focusedId
    return (
      origin === 'overview' &&
      scene.paging.current.value?.id === pageBefore &&
      !scene.focus.terminal.value
    )
  }
  async function showCreated(
    destination: WindowDestination | undefined,
    target: TerminalRef,
    terminalId: string,
  ) {
    if (destination?.focusedId && destination.created) {
      scene.focus.maximize(destination.created)
      pendingCreated.value = undefined
      return
    }
    await nextTick()
    if (scene.focus.terminal.value) return
    const point = scene.paging.active.value ? { page: terminalId } : { fitNodeId: terminalId }
    if (!(await scene.camera.locate(point)) || pendingCreated.value !== target) return
    scene.focus.requestFocus({ kind: 'terminal', id: terminalId }, 'canvas')
    pendingCreated.value = undefined
  }
  /** Create a space (no `nativeSpaceId`) or a window, then show and focus it if the user is still here. */
  async function create(
    runtimeId: string,
    nativeSpaceId?: string,
    name?: string,
    destination?: WindowDestination,
  ) {
    const id = creationId(runtimeId, nativeSpaceId)
    if (creating.has(id)) return
    creating.add(id)
    cancelReveal()
    const started = intent
    const origin = destination?.canvasId || scene.route.canvasId.value,
      pageBefore = scene.paging.current.value?.id
    const reference =
      destination?.anchor.id ?? scene.graph.interaction.value ?? lastInteraction ?? pageBefore
    const referenceTerminalId =
      reference && workspace.terminalFor(reference)?.runtimeId === runtimeId ? reference : undefined
    try {
      const terminalId =
        destination?.created?.id ??
        (await requestTerminal(runtimeId, nativeSpaceId, name, referenceTerminalId)).terminalId
      if (destination) await placeCreated(origin, destination, terminalId)
      const target = { terminalId }
      const wanted = () => stillWanted(started, origin, destination, pageBefore)
      if (wanted()) pendingCreated.value = target
      await workspace.refresh()
      if (!wanted() || pendingCreated.value !== target) return
      scene.graph.rebuild()
      await showCreated(destination, target, terminalId)
    } finally {
      creating.delete(id)
    }
  }
  function createSpace(runtimeId: string) {
    void create(runtimeId).catch(notify.error)
  }
  /** Ask for an optional name, then create a window in the space. */
  function createWindow(runtimeId: string, nativeSpaceId: string, destination?: WindowDestination) {
    if (creating.has(creationId(runtimeId, nativeSpaceId))) return
    void nameWindowDialog(workspace, t, runtimeId, nativeSpaceId, destination, create)
  }
  /** Choose which windows to add to the canvas shown. */
  function choose() {
    if (scene.canvas.value) void addWindows(scene.canvas.value.id)
  }
  // Once the user moves on, a window created earlier no longer takes the camera.
  useEventListener(
    window,
    ['pointerdown', 'keydown', 'wheel', 'touchmove'],
    (event) => {
      if (shell.dialogOpen && creating.size) return
      scene.camera.release()
      const control =
        event.target instanceof Element
          ? event.target.closest<HTMLElement>('.overview-create')
          : null
      if (
        control?.dataset.runtimeId &&
        creating.has(creationId(control.dataset.runtimeId, control.dataset.nativeSpaceId)) &&
        (event.type === 'pointerdown' ||
          (event instanceof KeyboardEvent && ['Enter', ' '].includes(event.key)))
      )
        return
      cancelReveal()
      scene.reveal.interacted(event)
    },
    { capture: true, passive: true },
  )

  return {
    creating,
    pendingCreated,
    creationId,
    cancelReveal,
    remember,
    forget() {
      lastInteraction = undefined
    },
    createSpace,
    createWindow,
    editSpace,
    editWindow,
    choose,
    addNote,
  }
}
export type CanvasWindows = ReturnType<typeof useCanvasWindows>
