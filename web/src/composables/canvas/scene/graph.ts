import { computed, ref, shallowReactive, watch } from 'vue'
import { dequal } from 'dequal/lite'
import type { PositionChange } from '@xyflow/vue'
import { useEventListener, useMousePressed, useTimeoutFn } from '@vueuse/core'
import { useI18n } from 'vue-i18n'
import { apiRevision } from '../../../api/api.ts'
import { activeInstance } from '../../instances/instances.ts'
import { isSystemCanvas } from '../../../../../shared/system-canvases.ts'
import { defaultWindowSize } from '../../../../../shared/window-size.ts'
import { windowVisualState } from '../../../utils/workspace/canvas-status.ts'
import { isReachable } from '../../../utils/workspace/runtime-status.ts'
import { noteScrollKey } from '../../notes/note-scroll.ts'
import { liveTerminalMetadata } from '../../terminal/terminal-metadata.ts'
import { cachedTerminalView } from '../../terminal/terminal-session.ts'
import { terminalIdentityKey } from '../../../utils/terminal/terminal-identity.ts'
import { cardName } from '../../../utils/canvas/card-name.ts'
import { cardZoomKey } from '../../../utils/canvas/card-zoom.ts'
import { useOrderTransition } from '../order-transition.ts'
import { overviewTopology, overviewSpaceLayout } from '../../../utils/canvas/overview.ts'
import { ringLayout, type RingPin } from '../../../utils/canvas/ring-layout.ts'
import {
  isTerminalNode,
  type AssetData,
  type NoteData,
  type TerminalData,
  type CanvasNode,
  type AssetCanvasNode,
  type NoteCanvasNode,
  type RuntimeSnapshot,
  type TerminalCanvasNode,
} from '../../../api/types.ts'
import { nodeBounds, type CardNode, type GraphNode } from './nodes.ts'
import type { CanvasScene } from './scene.ts'

type FoundTerminal = ReturnType<CanvasScene['workspace']['terminalFor']>
type Translate = ReturnType<typeof useI18n>['t']

function terminalName(terminalId: string, found: FoundTerminal, closed: boolean, t: Translate) {
  return (
    found?.window?.name ||
    cachedTerminalView(terminalId)?.name ||
    t(closed ? 'app.closedWindow' : 'app.window')
  )
}
function terminalSubtitle(found: FoundTerminal, t: Translate) {
  return `${found?.listing?.name || t('app.unknownConnection')} / ${found?.space?.name || t('app.space')}`
}

interface GraphContext {
  scene: CanvasScene
  workspace: CanvasScene['workspace']
  shell: CanvasScene['shell']
  t: Translate
}

function terminalDataOf(
  workspace: CanvasScene['workspace'],
  shell: CanvasScene['shell'],
  t: Translate,
  node: TerminalCanvasNode,
  canvasId: string,
): TerminalData {
  const found = workspace.terminalFor(node.id)
  const visual = windowVisualState(found?.listing, found?.window, workspace.freshStatuses)
  const closed = liveTerminalMetadata.value.get(node.id) === null
  return {
    runtimeId: found?.runtimeId ?? '',
    canvasId,
    terminalId: node.id,
    preferenceKey: terminalIdentityKey(activeInstance.value.id, node.id),
    nativeSpaceId: found?.space.id,
    status: visual.status,
    statusFresh: visual.fresh,
    progress: visual.fresh ? found?.window?.progress : undefined,
    name: terminalName(node.id, found, closed, t),
    subtitle: terminalSubtitle(found, t),
    available: isReachable(found?.listing),
    closed,
    runtimeOffline: !!found && !isReachable(found.listing),
    panes: found?.window?.panes || [],
    overview: isSystemCanvas(canvasId),
    focus: false,
    mobile: shell.mobile,
  }
}

/** Only persist reading positions for a card still present on this account. */
function persistsIn(
  workspace: CanvasScene['workspace'],
  { revision, canvasId, id }: NoteData | AssetData,
) {
  return (
    apiRevision.value === revision &&
    !!workspace.state?.canvases
      .find((canvas) => canvas.id === canvasId)
      ?.nodes.some((candidate) => candidate.id === id)
  )
}

function cardDataOf<T extends NoteCanvasNode | AssetCanvasNode>(
  shell: CanvasScene['shell'],
  node: T,
  focus: boolean,
  canvasId: string,
) {
  const instanceKey = activeInstance.value.id
  return {
    ...node,
    revision: apiRevision.value,
    instanceKey,
    canvasId,
    zoomKey: cardZoomKey(instanceKey, node.id),
    mobile: shell.mobile,
    focus,
  }
}

function noteDataOf(
  shell: CanvasScene['shell'],
  node: NoteCanvasNode,
  focus: boolean,
  canvasId: string,
): NoteData {
  const data = cardDataOf(shell, node, focus, canvasId)
  return { ...data, scrollKey: noteScrollKey(data.instanceKey, data.canvasId, node.id) }
}

function assetDataOf(
  shell: CanvasScene['shell'],
  node: AssetCanvasNode,
  focus: boolean,
  canvasId: string,
): AssetData {
  return cardDataOf(shell, node, focus, canvasId)
}

function cardNodeOf<T extends CardNode>(
  node: CanvasNode,
  data: T['data'],
  system: boolean,
  scene: CanvasScene,
  shell: CanvasScene['shell'],
  t: Translate,
) {
  const editing = scene.layout.editing.value
  const draggable = !system && (!shell.mobile || editing)
  return {
    id: node.id,
    type: node.type,
    position: { x: node.x, y: node.y },
    width: node.width,
    height: node.height,
    data,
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
  } as T
}

function terminalNodeOf(
  node: TerminalCanvasNode,
  system: boolean,
  context: GraphContext,
): GraphNode {
  const { scene, workspace, shell, t } = context
  if (!system)
    node = { ...node, ...workspace.windowSize(node.id), ...scene.layout.geometry(node.id) }
  return cardNodeOf(
    node,
    terminalDataOf(workspace, shell, t, node, scene.route.canvasId.value),
    system,
    scene,
    shell,
    t,
  )
}

function canvasNodeOf(node: CanvasNode, context: GraphContext): GraphNode {
  const { scene, shell } = context
  if (isTerminalNode(node)) return terminalNodeOf(node, false, context)
  node = { ...node, ...scene.layout.geometry(node.id) }
  return cardNodeOf(
    node,
    node.type === 'asset'
      ? assetDataOf(shell, node, false, scene.route.canvasId.value)
      : noteDataOf(shell, node, false, scene.route.canvasId.value),
    false,
    scene,
    shell,
    context.t,
  )
}

function createNodeOf(
  scene: CanvasScene,
  listing: RuntimeSnapshot,
  nativeSpaceId: string | undefined,
  bounds: { x: number; y: number; width: number; height: number },
): GraphNode {
  return {
    id: scene.windows.creationId(listing.id, nativeSpaceId),
    type: 'create',
    position: { x: bounds.x, y: bounds.y },
    width: bounds.width,
    height: bounds.height,
    draggable: false,
    selectable: false,
    // The library lets the pointer through a node that is neither selectable nor draggable.
    style: { pointerEvents: 'all' },
    data: {
      runtimeId: listing.id,
      nativeSpaceId,
      context: [listing.name, listing.spaces.find((space) => space.id === nativeSpaceId)?.name]
        .filter(Boolean)
        .join(' / '),
      available: !listing.error && !['offline', 'error', 'disconnected'].includes(listing.status),
    },
  }
}

interface OverviewBuild {
  scene: CanvasScene
  workspace: CanvasScene['workspace']
  view: CanvasScene['view']
  t: Translate
  visibleOverview: { readonly value: ReturnType<typeof overviewTopology> }
  terminalNode: (node: TerminalCanvasNode, system?: boolean) => GraphNode
  createNode: (
    listing: RuntimeSnapshot,
    nativeSpaceId: string | undefined,
    bounds: { x: number; y: number; width: number; height: number },
  ) => GraphNode
}

/** Overview: each Runtime is one group, labelled by its Connection and Runtime names. */
function overviewNodesOf(build: OverviewBuild): GraphNode[] {
  const { workspace, view, t, visibleOverview, terminalNode, createNode } = build
  const result: GraphNode[] = []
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
        type: 'overview-group',
        position: { x: 0, y },
        width,
        height,
        zIndex: -1,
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
        },
        draggable: false,
        selectable: false,
      })
      let rowY = y + 68
      for (const { space, height: rowHeight, layout } of rows) {
        result.push({
          id: `space:${runtime.id}:${space.id}`,
          type: 'overview-group',
          position: { x: 24, y: rowY },
          width: width - 48,
          height: 24,
          data: { kind: 'space', name: space.name, count: space.terminals.length },
          draggable: false,
          selectable: false,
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

function workingSetNodesOf(
  workspace: CanvasScene['workspace'],
  ringPin: RingPin | undefined,
  terminalNode: (node: TerminalCanvasNode, system?: boolean) => GraphNode,
): GraphNode[] {
  const cards = Array.from(workspace.workingSetIds, (id) => ({ id, ...workspace.windowSize(id) }))
  // Reads re-order the ring, not the cards: moving a card's element in the page would take the
  // keyboard from its terminal, so the cards keep one order and paging follows the ring's.
  return ringLayout(cards, ringPin)
    .map((placed) => terminalNode({ type: 'terminal', ...placed }, true))
    .sort((a, b) => (a.id < b.id ? -1 : 1))
}

/** What a screen reader hears after cards were moved with the arrow keys. */
function announceMoveOn(
  moved: PositionChange[],
  context: {
    scene: CanvasScene
    find: CanvasScene['nodes']['find']
    t: Translate
    n: ReturnType<typeof useI18n>['n']
    announce: { value: string }
  },
) {
  const { scene, find, t, n, announce } = context
  const change = moved.find(({ id }) => id === scene.focus.activeElement.value?.dataset.id)
  const node = find(change?.id)
  if (!node) return
  announce.value =
    moved.length > 1
      ? t('app.cardsMoved', moved.length)
      : t('app.cardMoved', {
          name: cardName(node) || t(node.type === 'note' ? 'app.note' : 'app.card'),
          x: n(Math.round(node.position.x)),
          y: n(Math.round(node.position.y)),
        })
}

/** Takes over a new layout. While it is held, the cards shown only get their new data. */
function commitGraph(
  next: GraphNode[],
  holdLayout: boolean,
  current: readonly GraphNode[],
  show: CanvasScene['nodes']['show'],
  find: CanvasScene['nodes']['find'],
  updated: CanvasScene['nodes']['updated'],
) {
  const data = new Map(next.map((node) => [node.id, node.data]))
  show(
    holdLayout
      ? current.map((node) => updated(node, { data: data.get(node.id) }))
      : next.map((node) => {
          const current = find(node.id)
          return current ? updated(current, node) : node
        }),
  )
}

function overviewTransition(transition: {
  scene: CanvasScene
  workspace: CanvasScene['workspace']
  commit: (next: GraphNode[], holdLayout?: boolean) => void
  overviewNodes: () => GraphNode[]
  pointerDown: { readonly value: boolean }
}) {
  const { scene, workspace, commit, overviewNodes, pointerDown } = transition
  const { isPending: settling, start: settle } = useTimeoutFn(() => {}, 200, { immediate: false })
  // Keep a short quiet period through wheel tails and toolbar zoom animations.
  useEventListener(scene.surface, ['wheel', 'pointerup', 'keyup'], () => settle(), {
    passive: true,
    capture: true,
  })
  return useOrderTransition<GraphNode>({
    current: () => scene.nodes.all.value,
    target: overviewNodes,
    commit,
    enabled: () => scene.kind.value === 'overview' && workspace.topologyLoaded,
    active: () =>
      scene.kind.value === 'overview' &&
      workspace.pageVisible &&
      !scene.focus.maximized.value &&
      !scene.route.request.value,
    blocked: () =>
      scene.minimapOpen.value ||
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
      else if (manual && scene.nodes.all.value.length) await scene.camera.fitAll(false)
    },
  })
}

/** Manual changes to Overview's filters or wrap setting also fit the result. */
function rebuildGraph(
  change: 'auto' | 'manual',
  scene: CanvasScene,
  workspace: CanvasScene['workspace'],
  layouts: Record<CanvasScene['kind']['value'], () => GraphNode[]>,
  overviewMotion: { request: (change: 'auto' | 'manual') => void },
  commit: (next: GraphNode[], holdLayout?: boolean) => void,
) {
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

/** Lays out the canvas shown, and keeps its nodes in step with shared state. */
export function useCanvasGraph(scene: CanvasScene) {
  const { workspace, edits, view, shell } = scene
  const { all: nodes, find, show, updated, update } = scene.nodes
  /** Cards whose screens are displayed by a different window. */
  const elsewhere = shallowReactive(new Set<string>())
  const { t, n, locale } = useI18n()
  /** The window Overview keeps listed although the filter would hide it. */
  const interaction = computed(() => {
    if (scene.kind.value !== 'overview') return
    return (
      scene.windows.pendingCreated.value?.terminalId ??
      scene.focus.selected.value?.terminalId ??
      scene.reveal.target('overview')?.terminalId ??
      scene.focus.terminal.value?.id ??
      scene.focus.activeElement.value?.closest<HTMLElement>('.terminal-card')?.dataset.terminalId
    )
  })
  const visibleOverview = computed(() =>
    overviewTopology(
      workspace.topology,
      {
        statuses: view.statuses,
        excluded: view.scope === 'unplaced' ? workspace.placedWindows : undefined,
      },
      view.order,
      view.filtered ? interaction.value : undefined,
    ),
  )
  const visibleOverviewCount = computed(() =>
    visibleOverview.value.reduce(
      (total, connection) =>
        total + connection.spaces.reduce((sum, space) => sum + space.terminals.length, 0),
      0,
    ),
  )

  const terminalData = (node: TerminalCanvasNode, canvasId = scene.route.canvasId.value) =>
    terminalDataOf(workspace, shell, t, node, canvasId)
  /** Only persist reading positions for a card still present on this account. */
  const persists = (data: NoteData | AssetData) => persistsIn(workspace, data)
  const noteData = (node: NoteCanvasNode, focus = false, source?: string) =>
    noteDataOf(shell, node, focus, source ?? scene.route.canvasId.value)
  const assetData = (node: AssetCanvasNode, focus = false, source?: string) =>
    assetDataOf(shell, node, focus, source ?? scene.route.canvasId.value)
  const terminalNode = (node: TerminalCanvasNode, system = false): GraphNode =>
    terminalNodeOf(node, system, { scene, workspace, shell, t })
  const canvasNode = (node: CanvasNode): GraphNode =>
    canvasNodeOf(node, { scene, workspace, shell, t })

  const createNode = (
    listing: RuntimeSnapshot,
    nativeSpaceId: string | undefined,
    bounds: { x: number; y: number; width: number; height: number },
  ) => createNodeOf(scene, listing, nativeSpaceId, bounds)
  /** Overview: each Runtime is one group, labelled by its Connection and Runtime names. */
  const overviewNodes = () =>
    overviewNodesOf({ scene, workspace, view, t, visibleOverview, terminalNode, createNode })
  /** The working set keeps the window on screen in place while the rest of the ring re-forms. */
  let ringPin: RingPin | undefined
  function pinRing(node: GraphNode | undefined) {
    ringPin = node && {
      id: node.id,
      x: node.position.x + node.width / 2,
      y: node.position.y + node.height / 2,
    }
  }
  /** Working set: recently used windows around a ring, most recent first. */
  const workingSetNodes = () => workingSetNodesOf(workspace, ringPin, terminalNode)
  /** What a screen reader hears after cards were moved with the arrow keys. */
  const announcement = ref('')
  function announceMove(moved: PositionChange[]) {
    announceMoveOn(moved, { scene, find, t, n, announce: announcement })
  }

  /** Takes over a new layout. While it is held, the cards shown only get their new data. */
  const commit = (next: GraphNode[], holdLayout = false) =>
    commitGraph(next, holdLayout, nodes.value, show, find, updated)
  /** Asset cards show only while this browser has Assets switched on. */
  const assetsShown = () => view.features.includes('assets')
  const customNodes = () =>
    (scene.canvas.value?.nodes || [])
      .filter((node) => node.type !== 'asset' || assetsShown())
      .map(canvasNode)

  // Overview reorders wait for a quiet moment and then animate; nothing else does.
  const overviewMotion = overviewTransition({
    scene,
    workspace,
    commit,
    overviewNodes,
    pointerDown: useMousePressed({ target: scene.surface, capture: true }).pressed,
  })
  const layouts = { overview: overviewNodes, 'working-set': workingSetNodes, custom: customNodes }
  /** Manual changes to Overview's filters or wrap setting also fit the result. */
  function rebuild(change: 'auto' | 'manual' = 'auto') {
    rebuildGraph(change, scene, workspace, layouts, overviewMotion, commit)
  }
  // Batch manual filter changes with any resulting membership and focus changes.
  const arrangement = computed(() =>
    scene.kind.value === 'overview'
      ? [view.statuses, view.scope, view.order, view.perRow]
      : undefined,
  )
  watch(
    [
      scene.route.canvasId,
      arrangement,
      () => workspace.topologyLoaded,
      () => (scene.kind.value === 'overview' ? visibleOverview.value : workspace.topology),
      () => workspace.freshStatuses,
      () => (scene.custom.value ? scene.canvas.value?.nodes : workspace.windowSizes),
      () => scene.custom.value && assetsShown(),
      () => scene.kind.value === 'working-set' && workspace.workingSetIds,
    ],
    ([id, settings], [previous, prior]) => {
      // Arrival rebuilds after clearing the old focus and gesture.
      if (id === previous && !scene.layout.gesturing())
        rebuild(settings !== prior ? 'manual' : 'auto')
    },
  )
  edits.onNoteChanged(({ id, patch }) => {
    const node = find(id)
    if (node?.type === 'note') update(id, { data: { ...node.data, ...patch } })
  })
  watch(interaction, scene.windows.remember)
  watch(locale, () => {
    announcement.value = ''
    if (workspace.topologyLoaded) commit(layouts[scene.kind.value]())
  })
  watch(
    () => shell.mobile,
    () => {
      if (!scene.layout.editing.value) rebuild()
    },
  )

  /** A terminal card as the plain canvas node it stands for. */
  function terminalOf(id: string): TerminalCanvasNode | undefined {
    const node = find(id)
    return node?.type === 'terminal' ? { type: 'terminal', ...nodeBounds(node) } : undefined
  }
  return {
    elsewhere,
    interaction,
    visibleOverview,
    visibleOverviewCount,
    terminalData,
    noteData,
    persists,
    assetData,
    rebuild,
    announcement,
    announceMove,
    pinRing,
    /** Select one card alone, which draws it in front of the others. */
    select(id: string) {
      show(nodes.value.map((node) => updated(node, { selected: node.id === id })))
    },
    terminalOf,
    /** A card of the canvas shown. */
    nodeOf: (id: string): CanvasNode | undefined =>
      scene.canvas.value?.nodes.find((node) => node.id === id) ?? terminalOf(id),
  }
}
export type CanvasGraph = ReturnType<typeof useCanvasGraph>
