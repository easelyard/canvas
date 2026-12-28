import { computed, ref, watch } from 'vue'
import { apiRevision } from '../../api/api.ts'
import type { DeviceView } from '../../../../shared/presence.ts'
import { isSystemCanvas } from '../../../../shared/system-canvases.ts'
import { recallCanvasLocation } from '../../utils/canvas/canvas-location.ts'
import type { CanvasTarget } from '../../utils/canvas/canvas-jump.ts'
import { useTimeFormat } from '../time-format.ts'
import type { CanvasScene } from '../canvas/scene/scene.ts'

// Only custom canvases share their coordinates. Managed canvases follow a terminal.
function deviceRegion({ camera, width, height }: DeviceView) {
  if (!camera) return
  width /= camera.zoom
  height /= camera.zoom
  return { x: camera.x - width / 2, y: camera.y - height / 2, width, height }
}

/** The other devices on the canvas shown: where each one is, and how to go there. */
export function usePeers(scene: CanvasScene) {
  const { workspace, route, focus, shell, paging, graph, minimapOpen } = scene
  const time = useTimeFormat()
  const overviewIds = computed(
    () =>
      new Set(
        graph.visibleOverview.value.flatMap((r) =>
          r.spaces.flatMap((s) => s.terminals.map((t) => t.id)),
        ),
      ),
  )

  // A missing target is activity only. Never substitute a different page or canvas.
  function systemDestination(canvas: string, frameId: string): CanvasTarget | undefined {
    if (!(canvas === 'overview' ? overviewIds.value : workspace.workingSetIds).has(frameId)) return
    const paged =
      canvas === 'working-set' ||
      (canvas === route.canvasId.value
        ? paging.active.value
        : recallCanvasLocation(localStorage, route.instanceId.value, canvas)?.view === 'paged')
    return paged
      ? { page: frameId, frameId, view: 'paged' as const }
      : { fitNodeId: frameId, frameId }
  }
  function customDestination(
    view: DeviceView,
    canvas: string,
    frameId: string,
    fitCard: boolean,
  ): CanvasTarget | undefined {
    const nodes = workspace.canvases.find((c) => c.id === canvas)?.nodes
    if (!nodes?.length) return
    const assets = scene.view.features.includes('assets')
    const card = nodes.find((n) => n.id === frameId && (n.type !== 'asset' || assets))
    const region = !fitCard && deviceRegion(view)
    if (!region) return card && { fitNodeId: frameId, frameId }
    if (!assets && nodes.every((n) => n.type === 'asset')) return
    // A saved view stays put even when its card has moved or disappeared.
    const rect = card?.type === 'terminal' ? { ...card, ...workspace.windowSize(card.id) } : card
    return { region, frameId: rect && scene.flow.isNodeIntersecting(rect, region) ? frameId : '' }
  }
  function destination(view: DeviceView, fitCard = false): CanvasTarget | undefined {
    const canvas = view.canvas.id,
      frameId = view.card?.id ?? ''
    return isSystemCanvas(canvas)
      ? systemDestination(canvas, frameId)
      : customDestination(view, canvas, frameId, fitCard)
  }
  function link(view: DeviceView, fitCard = false) {
    const target = destination(view, fitCard)
    if (target) return () => scene.visit(view.canvas.id, target)
  }

  const preview = ref('')
  const list = computed(() => {
    const here = (v: DeviceView) => v.canvas.id === route.canvasId.value
    return workspace.devices
      .flatMap(({ id, name, avatar, color, views, positions }) => {
        if (id === scene.session.deviceId) return []
        const live = views.find(here),
          view = live ?? positions.find(here)
        if (!view) return []
        const target = destination(view)
        if (!target) return []
        return [
          {
            id,
            name,
            color,
            view,
            destination: target,
            away: !live,
            label: [name, target.frameId && view.card?.name, !live && time.when(view.activeAt)]
              .filter(Boolean)
              .join(' · '),
            slot: 'peer' as const,
            avatar: { src: avatar, alt: name },
            'data-peer': id,
            onSelect: () => select(id),
          },
        ]
      })
      .sort(
        (a, b) =>
          Number(a.away) - Number(b.away) ||
          (a.away ? b.view.activeAt - a.view.activeAt : 0) ||
          a.name.localeCompare(b.name),
      )
  })
  const previewed = computed(() => list.value.find((peer) => peer.id === preview.value))
  function select(id: string, confirm = false) {
    const peer = list.value.find((item) => item.id === id)
    if (!peer) return
    if (shell.mobile && !confirm) {
      const show = preview.value !== id
      minimapOpen.value = show
      if (show) preview.value = id
      return
    }
    minimapOpen.value = false
    void scene.visit(route.canvasId.value, peer.destination)
  }
  // Nuxt UI's menu items receive focus from both arrow keys and pointer movement.
  watch(focus.activeElement, (el, old) => {
    if (shell.mobile) return
    const id = el?.getAttribute('data-peer')
    if (id) preview.value = id
    else if (old?.hasAttribute('data-peer')) preview.value = ''
  })
  watch(
    [() => workspace.pageVisible, () => shell.featurePage, route.canvasId, apiRevision],
    () => (preview.value = ''),
  )
  // On touch the map was opened for this device, which may leave.
  watch(previewed, (peer, previous) => {
    if (!peer && previous && shell.mobile) minimapOpen.value = false
  })

  return { list, preview, previewed, select, link }
}
