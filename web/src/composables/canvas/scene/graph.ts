import { computed, ref, toRaw, watch } from 'vue'
import { dequal } from 'dequal/lite'
import type { Node, NodePositionChange } from '@vue-flow/core'
import { useEventListener, useMousePressed, useTimeoutFn } from '@vueuse/core'
import { useI18n } from 'vue-i18n'
import { apiRevision } from '../../../api/api.ts'
import { activeInstance } from '../../instances/instances.ts'
import { defaultWindowSize } from '../../../../../shared/window-size.ts'
import { windowVisualState } from '../../../utils/workspace/canvas-status.ts'
import { windowIsClosed } from '../../../utils/workspace/live-topology.ts'
import { noteScrollKey } from '../../notes/note-scroll.ts'
import { liveTerminalMetadata } from '../../terminal/terminal-metadata.ts'
import { cachedTerminalView } from '../../terminal/terminals.ts'
import { terminalIdentityKey } from '../../../utils/terminal/terminal-identity.ts'
import { cardZoomKey } from '../../../utils/canvas/card-zoom.ts'
import { useOrderTransition } from '../order-transition.ts'
import {
  overviewTopology,
  overviewSpaceLayout,
  type OverviewInteraction,
} from '../../../utils/canvas/overview.ts'
import { ringLayout, type RingPin } from '../../../utils/canvas/ring-layout.ts'
import {
  isTerminalNode,
  type CanvasNode,
  type AssetCanvasNode,
  type AssetData,
  type NoteCanvasNode,
  type NoteData,
  type RuntimeSnapshot,
  type TerminalCanvasNode,
  type TerminalData,
} from '../../../api/types.ts'
import type { CanvasScene } from './scene.ts'

const cardTypes = ['terminal', 'note', 'asset'] as const
export const isCard = (node: Pick<Node, 'type'>) =>
  (cardTypes as readonly string[]).includes(node.type || '')
/** A window's card in the node list, whichever canvas reference or system layout drew it. */
export const windowNode = (nodes: readonly Node[], target: OverviewInteraction) =>
  nodes.find((node) => node.type === 'terminal' && node.id === target.terminalId)
/** The cards of the current canvas as VueFlow nodes, kept in step with shared state. */
export function useCanvasGraph(scene: CanvasScene) {
  const { workspace, edits, view, shell, flow } = scene
  const { t, n, locale } = useI18n()
  const { nodes, setNodes, findNode, ariaLiveMessage } = flow
  /** Bumped to remount VueFlow after a maximized card returns to the canvas. */
  const key = ref(0)
  /** The first camera for this canvas has been applied; reorders may animate from here. */
  let presented = false

  /** The window Overview keeps listed although the filter would hide it. */
  const interaction = computed<OverviewInteraction | undefined>(() => {
    if (scene.kind.value !== 'overview') return
    return (
      scene.windows.pendingCreated.value ||
      scene.focus.selected.value ||
      scene.reveal.target('overview') ||
      (scene.focus.terminal.value ? { terminalId: scene.focus.terminal.value.id } : undefined) ||
      focusedWindow()
    )
  })
  function focusedWindow() {
    const card = scene.focus.activeElement.value?.closest<HTMLElement>('.terminal-card')
    if (card?.dataset.runtimeId && card.dataset.terminalId)
      return {
        terminalId: card.dataset.terminalId,
      }
  }
  const visibleOverview = computed(() =>
    overviewTopology(
      workspace.topology,
      {
        statuses: view.statuses,
        excluded: view.scope === 'unplaced' ? workspace.placedWindows : undefined,
      },
      view.order,
      interaction.value,
    ),
  )
  const visibleOverviewCount = computed(() =>
    visibleOverview.value.reduce(
      (total, connection) =>
        total + connection.spaces.reduce((sum, space) => sum + space.terminals.length, 0),
      0,
    ),
  )

  function terminalData(node: TerminalCanvasNode, system = !scene.custom.value): TerminalData {
    const found = workspace.terminalFor(node.id)
    const runtimeId = found?.runtimeId ?? ''
    const visual = windowVisualState(found?.listing, found?.window, workspace.freshStatuses)
    const closed = windowIsClosed(found?.listing, node.id, liveTerminalMetadata.value.get(node.id))
    return {
      runtimeId,
      width: node.width,
      height: node.height,
      terminalId: node.id,
      preferenceKey: terminalIdentityKey(activeInstance.value.id, node.id),
      nativeSpaceId: found?.space.id,
      status: visual.status,
      statusFresh: visual.fresh,
      progress: visual.fresh ? found?.window?.progress : undefined,
      name:
        found?.window?.name ||
        cachedTerminalView(node.id)?.name ||
        t(closed ? 'app.closedWindow' : 'app.window'),
      subtitle: `${found?.listing?.name || t('app.unknownConnection')} / ${found?.space?.name || t('app.space')}`,
      available: found?.listing.status === 'online' && !found.listing.error,
      closed,
      runtimeOffline: !!found && (found.listing.status !== 'online' || !!found.listing.error),
      panes: found?.window?.panes || [],
      overview: system,
      focus: false,
      mobile: shell.mobile,
    }
  }
  /** Only persist reading positions for a card still present on this account. */
  function persists({ revision, canvasId, id }: NoteData | AssetData) {
    return (
      apiRevision.value === revision &&
      !!workspace.state?.canvases
        .find((canvas) => canvas.id === canvasId)
        ?.nodes.some((candidate) => candidate.id === id)
    )
  }
  function cardData<T extends NoteCanvasNode | AssetCanvasNode>(node: T, focus: boolean) {
    const instanceKey = activeInstance.value.id
    return {
      ...node,
      revision: apiRevision.value,
      instanceKey,
      canvasId: scene.route.canvasId.value,
      zoomKey: cardZoomKey(instanceKey, node.id),
      mobile: shell.mobile,
      focus,
    }
  }
  function noteData(node: NoteCanvasNode, focus = false): NoteData {
    const data = cardData(node, focus)
    return { ...data, scrollKey: noteScrollKey(data.instanceKey, data.canvasId, node.id) }
  }
  function assetData(node: AssetCanvasNode, focus = false): AssetData {
    return cardData(node, focus)
  }

  function cardNode(node: CanvasNode, data: object, system = false): Node {
    const editing = scene.layout.editing.value
    const draggable = !system && (!shell.mobile || editing)
    return {
      id: node.id,
      type: node.type,
      position: { x: node.x, y: node.y },
      data,
      class: scene.morph.nodeClass,
      style: { width: `${node.width}px`, height: `${node.height}px` },
      draggable,
      domAttributes: {
        'aria-roledescription': t('app.card'),
        'aria-describedby': shell.mobile
          ? undefined
          : draggable
            ? 'canvas-card-move-help'
            : 'canvas-card-select-help',
      },
      selectable: !shell.mobile,
      dragHandle: editing ? '.card-layout-mask' : '.drag-handle',
    }
  }
  function terminalNode(node: TerminalCanvasNode, system = false): Node {
    if (!system)
      node = { ...node, ...workspace.windowSize(node.id), ...scene.layout.geometry(node.id) }
    return cardNode(node, terminalData(node, system), system)
  }
  function canvasNode(node: CanvasNode): Node {
    if (isTerminalNode(node)) return terminalNode(node)
    node = { ...node, ...scene.layout.geometry(node.id) }
    return cardNode(node, node.type === 'asset' ? assetData(node) : noteData(node))
  }

  function createNode(
    listing: RuntimeSnapshot,
    nativeSpaceId: string | undefined,
    bounds: { x: number; y: number; width: number; height: number },
  ): Node {
    const id = scene.windows.creationId(listing.id, nativeSpaceId)
    return {
      id,
      type: 'create',
      position: { x: bounds.x, y: bounds.y },
      draggable: false,
      selectable: false,
      style: { width: `${bounds.width}px`, height: `${bounds.height}px` },
      data: {
        runtimeId: listing.id,
        nativeSpaceId,
        width: bounds.width,
        height: bounds.height,
        context: [listing.name, listing.spaces.find((space) => space.id === nativeSpaceId)?.name]
          .filter(Boolean)
          .join(' / '),
        available: !listing.error && !['offline', 'error', 'disconnected'].includes(listing.status),
      },
    }
  }
  /** Overview: each Runtime is one group, labelled by its Connection and Runtime names. */
  function overviewNodes(): Node[] {
    const result: Node[] = []
    const creation = view.showsCreation
    let y = 0
    for (const { connection: config, runtimes } of workspace.connectionGroups) {
      for (const { runtime, listing } of runtimes) {
        if (!listing) continue
        const visible = visibleOverview.value.find((item) => item.id === listing.id)
        const rows = listing.spaces.flatMap((space) => {
          const terminals = visible?.spaces.find((item) => item.id === space.id)?.terminals || []
          if (!terminals.length && !creation) return []
          const layout = overviewSpaceLayout(
            terminals.map((window) => workspace.windowSize(window.id)),
            view.perRow,
            creation,
            defaultWindowSize,
            { x: 24, y: 34 },
          )
          return [{ space: { ...space, terminals }, layout, height: 54 + layout.height }]
        })
        if (!rows.length && !creation) continue
        const width = Math.max(
          defaultWindowSize.width + 48,
          ...rows.map((row) => 48 + row.layout.width),
        )
        const height = (creation ? 132 : 78) + rows.reduce((sum, row) => sum + row.height, 0)
        result.push({
          id: `runtime:${runtime.id}`,
          type: 'group',
          position: { x: 0, y },
          data: {
            kind: 'runtime',
            name: `${config.name} / ${runtime.name}`,
            subtitle:
              config.transport === 'local'
                ? t('app.local')
                : config.transport === 'ssh'
                  ? 'SSH'
                  : t('app.canvasConnect'),
            count: rows.reduce((sum, row) => sum + row.space.terminals.length, 0),
            width,
            height,
          },
          draggable: false,
          selectable: false,
          style: {
            width: `${width}px`,
            height: `${height}px`,
            zIndex: '-1',
            pointerEvents: 'none',
          },
        })
        let rowY = y + 68
        for (const { space, height: rowHeight, layout } of rows) {
          result.push({
            id: `space:${runtime.id}:${space.id}`,
            type: 'group',
            position: { x: 24, y: rowY },
            data: { kind: 'space', name: space.name, count: space.terminals.length },
            draggable: false,
            selectable: false,
            style: { width: `${width - 48}px`, pointerEvents: 'none' },
          })
          space.terminals.forEach((window, index) => {
            const card = layout.cards[index]!
            result.push(
              terminalNode(
                {
                  type: 'terminal',
                  id: window.id,
                  ...card,
                  y: rowY + card.y,
                },
                true,
              ),
            )
          })
          const create = layout.cards[space.terminals.length]
          if (create) result.push(createNode(listing, space.id, { ...create, y: rowY + create.y }))
          rowY += rowHeight
        }
        if (creation)
          result.push(
            createNode(listing, undefined, {
              x: 24,
              y: rowY + 4,
              width: width - 48,
              height: 32,
            }),
          )
        y += height + 48
      }
    }
    return result
  }

  /** The working set keeps the window on screen in place while the rest of the ring re-forms. */
  let ringPin: RingPin | undefined
  function pinRing(node: Node | undefined) {
    ringPin = node && {
      id: node.id,
      x: node.position.x + node.data.width / 2,
      y: node.position.y + node.data.height / 2,
    }
  }
  /** Working set: recently used windows around a ring, most recent first. */
  function workingSetNodes(): Node[] {
    const ids = new Set(workspace.workingSetEntries.map(({ terminalId }) => terminalId))
    const cards = [...ids].map((id) => ({ id, ...workspace.windowSize(id) }))
    // Reads re-order the ring, not the cards: moving a card's element in the page would take the
    // keyboard from its terminal, so the cards keep one order and paging follows the ring's.
    return ringLayout(cards, ringPin)
      .map((placed) => terminalNode({ type: 'terminal', ...placed }, true))
      .sort((a, b) => (a.id < b.id ? -1 : 1))
  }

  function announceMove(moved: NodePositionChange[]) {
    const active = document.activeElement
    if (
      !(active instanceof HTMLElement) ||
      !scene.surface.value?.contains(active) ||
      !active.matches('.vue-flow__node, .vue-flow__nodesselection-rect')
    )
      return
    const change = active.matches('.vue-flow__nodesselection-rect')
      ? moved[0]
      : moved.find((item) => item.id === active.dataset.id)
    if (!change) return
    if (moved.length > 1) {
      ariaLiveMessage.value = t('app.cardsMoved', moved.length)
      return
    }
    const node = findNode(change.id)
    ariaLiveMessage.value = t('app.cardMoved', {
      name:
        node?.type === 'terminal'
          ? node.data.name
          : node?.type === 'note'
            ? node.data.title || t('app.note')
            : node?.data.asset?.filename || t('app.card'),
      x: n(Math.round(change.position.x)),
      y: n(Math.round(change.position.y)),
    })
  }

  // VueFlow reuses nodes by ID. Retain each data object too so moving a card or
  // receiving one terminal's metadata never rerenders unrelated terminal views.
  function commit(next: Node[], holdLayout = false) {
    let reorder = nodes.value.length !== next.length
    for (const [index, node] of next.entries()) {
      const current = findNode(node.id)
      if (!current || current !== nodes.value[index]) reorder = true
      if (!current) continue
      const data = holdLayout
        ? { ...node.data, width: current.data.width, height: current.data.height }
        : node.data
      if (!dequal(toRaw(current.data), data)) current.data = data
      if (holdLayout) continue
      node.data = current.data
      if (!dequal(current.position, node.position)) current.position = node.position
      if (!dequal(current.style, node.style)) current.style = node.style
      if (!dequal(current.domAttributes, node.domAttributes))
        current.domAttributes = node.domAttributes
      current.draggable = node.draggable
      current.selectable = node.selectable
      current.dragHandle = node.dragHandle
    }
    if (!holdLayout && reorder) setNodes(next)
  }
  /** Asset cards show only while this browser has Assets switched on. */
  const assetsShown = () => view.features.includes('assets')
  const customNodes = () =>
    (scene.canvas.value?.nodes || [])
      .filter((node) => node.type !== 'asset' || assetsShown())
      .map(canvasNode)

  // Overview reorders wait for a quiet moment and then animate; nothing else does.
  const { pressed: pointerDown } = useMousePressed({ target: scene.surface, capture: true })
  const { isPending: settling, start: settle } = useTimeoutFn(() => {}, 200, { immediate: false })
  // Keep a short quiet period through wheel tails and toolbar zoom animations.
  useEventListener(scene.surface, ['wheel', 'pointerup', 'keyup'], () => settle(), {
    passive: true,
    capture: true,
  })
  const overviewMotion = useOrderTransition<Node>({
    current: () => nodes.value,
    target: overviewNodes,
    commit,
    enabled: () => scene.kind.value === 'overview' && workspace.topologyLoaded,
    active: () =>
      scene.kind.value === 'overview' &&
      workspace.pageVisible &&
      !scene.focus.maximized.value &&
      !scene.route.request.value &&
      presented,
    blocked: () =>
      scene.menus.minimap.value ||
      pointerDown.value ||
      !!scene.camera.navigation.panning.value ||
      settling.value ||
      !!scene.focus.activeElement.value?.closest('.card-content'),
    scope: () => `${apiRevision.value}/${scene.route.canvasId.value}`,
    reduced: () => scene.reducedMotion.value,
    host: () => scene.surface.value,
    settled: async (manual) => {
      if (scene.focus.maximized.value || scene.route.request.value) return
      if (scene.paging.active.value) await scene.paging.fit()
      else if (manual && nodes.value.length) await scene.camera.fitAll(0)
    },
  })

  const layouts = { overview: overviewNodes, 'working-set': workingSetNodes, custom: customNodes }
  /** Manual changes to Overview's filters or wrap setting also fit the result. */
  function rebuild(change: 'auto' | 'manual' = 'auto') {
    if (!workspace.topologyLoaded) return
    const kind = scene.kind.value
    if (kind === 'overview') return overviewMotion.request(change)
    commit(layouts[kind]())
    // A reordered ring keeps its current card pinned. Refit only a removed
    // or resized card so a status update never interrupts a page turn.
    if (kind !== 'working-set' || scene.route.request.value || scene.focus.maximized.value) return
    const { current, pages } = scene.paging
    const page = current.value
      ? pages.value.find((item) => item.id === current.value?.id)
      : pages.value[0]
    if (!dequal(current.value, page)) {
      if (pages.value.length) scene.camera.queueResize()
      else {
        scene.paging.select(undefined)
        void scene.camera.save()
      }
    }
  }
  // Vue batches concurrent snapshot, discovery and read changes into one refresh.
  watch(
    [
      () => workspace.topologyLoaded,
      () => workspace.topology,
      () => workspace.freshStatuses,
      () => workspace.canvases,
      () => workspace.windowSizes,
      () => scene.kind.value === 'working-set' && workspace.workingSetEntries,
      assetsShown,
    ],
    () => {
      if (!scene.layout.gesturing()) rebuild()
    },
  )
  edits.onNoteChanged(({ id, patch }) => flow.updateNodeData(id, patch))
  watch(interaction, (value) => {
    scene.windows.remember(value)
    if (scene.kind.value === 'overview') rebuild()
  })
  watch(
    () => [view.statuses, view.scope, view.order, view.perRow],
    () => {
      if (scene.kind.value === 'overview') rebuild('manual')
    },
  )
  watch(locale, () => {
    ariaLiveMessage.value = ''
    if (workspace.topologyLoaded) commit(layouts[scene.kind.value]())
  })
  watch(
    () => shell.mobile,
    () => {
      if (!scene.layout.editing.value) rebuild()
    },
  )

  return {
    key,
    nodes,
    interaction,
    visibleOverview,
    visibleOverviewCount,
    terminalData,
    noteData,
    persists,
    assetData,
    rebuild,
    announceMove,
    pinRing,
    remount: () => key.value++,
    /** Reorders animate only once this canvas has been shown at its first camera. */
    setPresented(value: boolean) {
      presented = value
    },
    presented: () => presented,
    /** A terminal card as the plain canvas node it stands for. */
    terminalOf(id: string): TerminalCanvasNode | undefined {
      const node = findNode(id)
      return node?.type === 'terminal'
        ? {
            type: 'terminal',
            id,
            x: node.position.x,
            y: node.position.y,
            width: node.data.width,
            height: node.data.height,
          }
        : undefined
    },
  }
}
export type CanvasGraph = ReturnType<typeof useCanvasGraph>
