import { computed, ref, shallowRef, watch, type Ref, type ShallowRef } from 'vue'
import type { NodeChangeset, NodeDragEvent, PositionChange } from '@xyflow/vue'
import { useEventListener } from '@vueuse/core'
import { useI18n } from 'vue-i18n'
import {
  apiContext,
  isCurrentApi,
  orderedWrite,
  requireCurrentApi,
  segment,
  ApiError,
} from '../../../api/api.ts'
import { confirmAction } from '../../dialogs.ts'
import { inputMode } from '../../mobile-layout.ts'
import {
  resizeFromDelta,
  snapCardPosition,
  snapCardResize,
  type CardBounds,
} from '../../../utils/canvas/card-alignment.ts'
import { LayoutDraft } from '../../../utils/canvas/layout-draft.ts'
import { isTerminalNode } from '../../../api/types.ts'
import { isCard, nodeBounds, type GraphNode } from './nodes.ts'
import type { CanvasScene } from './scene.ts'

export const minimumCardSize = (kind?: string) =>
  kind === 'terminal' ? { width: 360, height: 220 } : { width: 240, height: 160 }

/** Drag and resize gestures with snapping to neighbours; changes go through `store`. */
function layoutGestures(
  scene: CanvasScene,
  draft: ShallowRef<LayoutDraft | undefined>,
  selected: Ref<string>,
) {
  const { workspace, edits, nodes } = scene
  const zoom = () => scene.flow.viewport.value.zoom
  /** The canvas a drag or resize is in progress on; shared updates wait for it to end. */
  let gesture = ''
  /** The last pointer event of the drag in progress. */
  let pointer: NodeDragEvent['event'] | undefined
  /** A resize in progress; `snapped` is missing until it changes something. */
  let resizing:
    { origin: CardBounds; rawOrigin: CardBounds; raw: CardBounds; snapped?: CardBounds } | undefined
  const snaps = () => !!scene.canvas.value?.snapToGrid

  function endGesture() {
    gesture = ''
    pointer = undefined
    resizing = undefined
  }
  /** The cards take the places they are saved at. A gesture that was cancelled saved nothing. */
  function finish() {
    endGesture()
    scene.graph.rebuild()
  }
  function dragStart(id?: string) {
    gesture = scene.route.canvasId.value
    if (!draft.value) return
    for (const { id, ...geometry } of nodes.all.value.map(nodeBounds))
      draft.value.capture(id, geometry)
    if (id) selected.value = id
  }
  // Vue Flow auto-pans in a 40px band. Snapping to the moving grid there
  // makes the card jump under a stationary pointer, so defer it until drop.
  function autoPanning() {
    const bounds = scene.surface.value?.getBoundingClientRect()
    const point = pointer && 'touches' in pointer ? pointer.touches[0] : pointer
    if (!bounds || !point) return false
    const { clientX: x, clientY: y } = point
    return Math.min(x - bounds.left, bounds.right - x, y - bounds.top, bounds.bottom - y) < 40
  }
  /** Snaps the cards that move together as one. */
  function snapDrag(moves: PositionChange[]) {
    const moving = new Map(moves.map(({ id, position }) => [id, position]))
    const cards = nodes.all.value.filter(isCard)
    const rects = cards
      .filter(({ id }) => moving.has(id))
      .map((node) => ({ ...nodeBounds(node), ...moving.get(node.id) }))
    const x = Math.min(...rects.map((rect) => rect.x)),
      y = Math.min(...rects.map((rect) => rect.y))
    const group = {
      id: '',
      x,
      y,
      width: Math.max(...rects.map((rect) => rect.x + rect.width)) - x,
      height: Math.max(...rects.map((rect) => rect.y + rect.height)) - y,
    }
    const peers = cards.filter(({ id }) => !moving.has(id)).map(nodeBounds)
    const snapped = snapCardPosition(group, peers, zoom())
    for (const move of moves)
      move.position = {
        x: move.position!.x + snapped.x - x,
        y: move.position!.y + snapped.y - y,
      }
  }
  function store(id: string, patch: Partial<Omit<CardBounds, 'id'>>) {
    if (draft.value) draft.value.update(id, patch)
    else if (scene.canvas.value) edits.editLayout(scene.canvas.value.id, id, patch)
  }
  function resizeStart(id: string, bounds: Omit<CardBounds, 'id'>) {
    dragStart()
    const node = nodes.find(id)
    const origin = node && nodeBounds(node)
    resizing = origin && {
      origin,
      rawOrigin: { id, ...bounds },
      raw: { id, ...bounds },
    }
  }
  /** A press on an edge that moved nothing, or a cancelled gesture, stores nothing. */
  function resizeEnd() {
    const resized = resizing?.snapped
    const node = scene.canvas.value?.nodes.find((item) => item.id === resized?.id)
    if (resized && node) {
      const { id, x, y, width } = resized
      const size = { width, height: Math.max(160, Math.min(3000, resized.height)) }
      if (!draft.value && isTerminalNode(node)) workspace.windowSizes[id] = size
      store(id, { x, y, ...size })
    }
    finish()
  }
  /** Snaps the resize in progress to its neighbours. */
  function snapResize(changes: NodeChangeset<GraphNode>) {
    const { origin, rawOrigin } = resizing!
    const own = changes.getForNode(origin.id)
    const size = own.find((change) => change.type === 'dimensions')
    if (!size?.resizing || !size.dimensions) return
    const raw = (resizing!.raw = {
      ...resizing!.raw,
      ...size.dimensions,
      ...own.find((change) => change.type === 'position')?.position,
    })
    const current = resizeFromDelta(origin, rawOrigin, raw)
    const rect = (resizing!.snapped = snaps()
      ? snapCardResize(
          origin,
          current,
          nodes.all.value.map(nodeBounds),
          zoom(),
          minimumCardSize(nodes.find(origin.id)?.type),
        )
      : current)
    size.dimensions = { width: rect.width, height: rect.height }
    changes.add({ id: origin.id, type: 'position', position: { x: rect.x, y: rect.y } })
  }
  /** Applies what Vue Flow asks for, with a drag or a resize snapped, and saves where a move ends. */
  function change(changes: NodeChangeset<GraphNode>) {
    if (resizing) snapResize(changes)
    // The last size of a resize comes unsnapped, after the card has its final one.
    for (const size of changes.getByType('dimensions'))
      if (size.resizing === false) size.dimensions = undefined
    const moves = changes.getByType('position').filter((move) => {
      // What is left of a drag that was cancelled, or whose canvas was left, moves nothing.
      if (!gesture && (move.dragging || nodes.find(move.id)?.dragging)) move.position = undefined
      return move.position && move.dragging !== undefined
    })
    const ended = moves.some((move) => move.dragging === false)
    if (gesture && moves.length && snaps() && (ended || !autoPanning())) snapDrag(moves)
    nodes.show(changes.applyTo(nodes.all.value))
    if (!ended) return
    for (const { id, position } of moves) store(id, position!)
    if (gesture) finish()
    // Arrow keys move a card without a drag.
    else scene.graph.announceMove(moves)
  }

  return {
    endGesture,
    dragStart,
    drag(event: NodeDragEvent['event']) {
      pointer = event
    },
    dragStop() {
      if (gesture) finish()
    },
    resizeStart,
    resizeEnd,
    change,
    cancelGesture: finish,
    gesturing: () => !!gesture,
  }
}

/**
 * Moving and resizing cards on a custom canvas. With a pointer each gesture saves by
 * itself; on touch the layout is edited as a draft that is applied or discarded whole.
 */
export function useCanvasLayout(scene: CanvasScene) {
  const { workspace, edits, shell, nodes } = scene
  const { t } = useI18n()
  const draft = shallowRef<LayoutDraft>()
  const editing = computed(() => !!draft.value)
  const busy = ref(false),
    selected = ref(''),
    error = ref('')
  /** The unsaved-draft prompt, while a navigation waits for its answer. */
  let exit: Promise<boolean> | undefined
  const gestures = layoutGestures(scene, draft, selected)

  // Closing the page would lose a draft with changes.
  useEventListener(window, 'beforeunload', (event) => {
    if (!draft.value?.changes.size) return
    event.preventDefault()
    event.returnValue = ''
  })

  /** Touch: stage every move and resize until the whole layout is applied. */
  async function start() {
    shell.menu = ''
    const eligible = () => shell.mobile && scene.custom.value && !!scene.canvas.value
    if (!eligible() || busy.value) return
    const canvasId = scene.route.canvasId.value,
      context = apiContext()
    if (
      !(await edits.flushAll()) ||
      !isCurrentApi(context) ||
      scene.route.canvasId.value !== canvasId ||
      !eligible()
    )
      return
    scene.focus.clearContent()
    selected.value = ''
    error.value = ''
    draft.value = new LayoutDraft(canvasId, nodes.all.value.map(nodeBounds))
    scene.graph.rebuild()
  }
  function discard() {
    if (busy.value) return
    draft.value = undefined
    selected.value = ''
    error.value = ''
    gestures.cancelGesture()
  }
  async function apply(): Promise<boolean> {
    const staged = draft.value
    if (!staged || busy.value) return !staged
    if (!staged.changes.size) {
      discard()
      return true
    }
    busy.value = true
    error.value = ''
    const context = apiContext()
    try {
      await orderedWrite(
        `/api/canvases/${segment(staged.canvasId)}/layout`,
        { nodes: [...staged.changes.values()] },
        false,
        context,
      )
      await workspace.sync()
      requireCurrentApi(context)
      busy.value = false
      discard()
      return true
    } catch (reason) {
      if (isCurrentApi(context)) {
        // Keep the draft after an ambiguous network failure; idempotent expectations allow a safe retry.
        await workspace.sync().catch(() => {})
        error.value =
          reason instanceof ApiError && reason.status === 409
            ? t('app.layoutConflict')
            : t('app.layoutFailed')
      }
      return false
    } finally {
      busy.value = false
    }
  }
  /** Before anything that would lose the draft: resolves true once it is safe to go on. */
  function leave(): Promise<boolean> {
    if (!draft.value) return Promise.resolve(true)
    if (busy.value) return Promise.resolve(false)
    if (!draft.value.changes.size) {
      discard()
      return Promise.resolve(true)
    }
    exit ??= confirmAction({
      title: t('app.layoutUnsaved'),
      description: t('app.layoutLeave'),
      cancel: t('app.layoutStay'),
      alternative: { button: t('app.layoutDiscard'), submit: async () => discard() },
      button: t('app.layoutApply'),
      submit: async () => {
        if (!(await apply())) throw new Error(error.value)
      },
    })
      .then(Boolean)
      .finally(() => (exit = undefined))
    return exit
  }

  // Switching to keyboard input ends touch editing; the switch waits for the draft's fate.
  let restoringMode = false
  function setMode(value: typeof inputMode.value) {
    restoringMode = true
    inputMode.value = value
    restoringMode = false
  }
  watch(
    inputMode,
    (value, previous) => {
      if (!editing.value || restoringMode || value === previous) return
      setMode(previous)
      void leave().then((allowed) => {
        if (allowed) setMode(value)
      })
    },
    { flush: 'sync' },
  )
  watch(
    () => shell.mobile,
    (mobile) => {
      if (mobile || !editing.value || restoringMode) return
      const preference = inputMode.value
      setMode('touch')
      void leave().then((allowed) => {
        if (allowed) setMode(preference)
      })
    },
    { flush: 'sync' },
  )

  return {
    editing,
    busy,
    selected,
    error,
    geometry: (id: string) => draft.value?.geometry(id),
    gesturing: gestures.gesturing,
    dragStart: gestures.dragStart,
    drag: gestures.drag,
    /** A drag that moved nothing ends without a last position. */
    dragStop: gestures.dragStop,
    resizeStart: gestures.resizeStart,
    resizeEnd: gestures.resizeEnd,
    change: gestures.change,
    cancelGesture: gestures.cancelGesture,
    start,
    discard,
    apply,
    leave,
    /** A canvas switch abandons any gesture in progress. */
    endGesture: gestures.endGesture,
  }
}
export type CanvasLayout = ReturnType<typeof useCanvasLayout>
