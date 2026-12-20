import { computed, ref, watch, onScopeDispose } from 'vue'
import { useEventListener, useResizeObserver, useDebounceFn } from '@vueuse/core'
import { api, apiRevision } from '../../api/api.ts'
import type { DeviceReport, DeviceView } from '../../../../shared/presence.ts'
import { isId } from '../../../../shared/ids.ts'
import { isSystemCanvas, recallCanvasLocation } from '../../utils/canvas/canvas-location.ts'
import type { CanvasTarget } from '../../utils/canvas/canvas-jump.ts'
import { useTimeFormat } from '../time-format.ts'
import { device } from './device.ts'
import type { CanvasScene } from '../canvas/scene/scene.ts'

// Only custom canvases share their coordinates. Managed canvases follow a terminal.
function deviceRegion({ camera, width, height }: DeviceView) {
  if (!camera) return
  width /= camera.zoom
  height /= camera.zoom
  return { x: camera.x - width / 2, y: camera.y - height / 2, width, height }
}

export function usePresence(scene: CanvasScene) {
  const { workspace, route, focus, shell, paging, graph, menus } = scene
  const time = useTimeFormat()
  const overviewIds = computed(
    () =>
      new Set(
        graph.visibleOverview.value.flatMap((r) =>
          r.spaces.flatMap((s) => s.terminals.map((t) => t.id)),
        ),
      ),
  )
  const workingIds = computed(() => new Set(workspace.workingSetEntries.map((e) => e.terminalId)))

  // A missing target is activity only. Never substitute a different page or canvas.
  function destination(view: DeviceView, fitCard = false): CanvasTarget | undefined {
    const canvas = view.canvas.id,
      frameId = view.card?.id ?? ''
    if (isSystemCanvas(canvas)) {
      if (!(canvas === 'overview' ? overviewIds : workingIds).value.has(frameId)) return
      const paged =
        canvas === 'working-set' ||
        (canvas === route.canvasId.value
          ? paging.active.value
          : recallCanvasLocation(localStorage, route.instanceId.value, canvas)?.view === 'paged')
      return paged
        ? { page: frameId, frameId, view: 'paged' as const }
        : { fitNodeId: frameId, frameId }
    }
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
  function link(view: DeviceView, fitCard = false) {
    const target = destination(view, fitCard)
    if (target) return () => scene.visit(view.canvas.id, target)
  }

  const preview = ref('')
  const peers = computed(() => {
    const here = (v: DeviceView) => v.canvas.id === route.canvasId.value
    return workspace.devices
      .flatMap(({ id, name, avatar, color, views, positions }) => {
        if (id === device.value.id) return []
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
            onSelect: () => selectPeer(id),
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
  const previewed = computed(() => peers.value.find((peer) => peer.id === preview.value))
  function selectPeer(id: string, confirm = false) {
    const peer = peers.value.find((item) => item.id === id)
    if (!peer) return
    if (shell.mobile && !confirm) {
      menus.minimap.value = preview.value !== id
      preview.value = menus.minimap.value ? id : ''
      return
    }
    preview.value = ''
    menus.minimap.value = false
    void scene.visit(route.canvasId.value, peer.destination)
  }
  // Nuxt UI's menu items receive focus from both arrow keys and pointer movement.
  watch(focus.activeElement, (el, old) => {
    if (shell.mobile) return
    const id = el?.getAttribute('data-peer')
    if (id) preview.value = id
    else if (old?.hasAttribute('data-peer')) preview.value = ''
  })
  watch(menus.minimap, (open) => {
    if (!open) preview.value = ''
  })
  watch(previewed, (peer, previous) => {
    if (!peer && previous && shell.mobile) menus.minimap.value = false
  })
  const selected = ref('')
  const visible = computed(
    () => workspace.pageVisible && !shell.featurePage && scene.session.authenticated,
  )
  function current(): DeviceReport['view'] {
    const area = paging.frame()
    if (!area || !route.current()) return null
    const { canvas, camera, page } = scene.camera.location()
    const id =
      focus.terminal.value?.id ||
      focus.cardId.value ||
      (paging.active.value ? page : selected.value)
    const node = graph.nodes.value.find((n) => n.id === id)
    const kind = node?.type ?? focus.terminal.value?.type
    const name =
      node?.data.title || node?.data.name || node?.data.asset?.name || node?.data.asset?.filename
    return {
      canvas: { id: canvas, name: scene.name.value },
      camera: scene.custom.value && !focus.maximized.value ? camera : undefined,
      ...area,
      card:
        id && (kind === 'terminal' || kind === 'note' || kind === 'asset')
          ? { id, kind, name: name?.slice(0, 500) }
          : undefined,
    }
  }

  let sequence = 0,
    registered = ''
  let lastAction = '',
    lastAt = 0
  let queue = Promise.resolve()
  let navigating = false
  let unsent: DeviceReport | undefined
  let retry: ReturnType<typeof setTimeout> | undefined
  // Serialize deliberate changes. On hide, send the final view immediately, even on slow links.
  function send(interaction = false) {
    const pageKey = workspace.pageKey
    if (!pageKey || (visible.value && route.request.value && !interaction)) return
    const hidden = !visible.value
    // Hiding bypasses the queue. Carry the last unacknowledged action with it.
    const last = hidden && !interaction && unsent?.pageKey === pageKey ? unsent.view : undefined
    const view = hidden && !interaction ? (last ?? null) : current()
    const profile = device.value
    const report: DeviceReport = {
      pageKey,
      view,
      interaction: !!view && (interaction || hidden),
      sequence: ++sequence,
      hidden,
    }
    if (report.interaction) unsent = report
    const post = async () => {
      if (
        workspace.pageKey !== pageKey ||
        (!interaction && !hidden && sequence !== report.sequence)
      )
        return
      if (registered !== pageKey) report.profile = profile
      try {
        await api('/api/presence', {
          method: 'POST',
          body: JSON.stringify(report),
          keepalive: hidden,
          signal: AbortSignal.timeout(6000),
        })
        if (unsent === report) unsent = undefined
        if (report.profile && device.value === profile) registered = pageKey
      } catch {
        if (report.sequence === sequence && workspace.pageKey === pageKey && visible.value)
          retry = setTimeout(() => void post(), 1500)
      }
    }
    clearTimeout(retry)
    if (hidden) void post()
    else queue = queue.then(post)
  }
  // The event stream tells us about everyone else. Only local intent advances our history.
  function activity(id = '', landed = false) {
    if (!visible.value || scene.layout.editing.value) return
    navigating = false
    selected.value = id
    const action = route.canvasId.value + '/' + id
    if (!landed && lastAction === action && Date.now() - lastAt < 2000) return
    moved.cancel()
    lastAction = action
    lastAt = Date.now()
    send(true)
  }
  function flushView() {
    send(navigating)
    navigating = false
  }
  const moved = useDebounceFn(flushView, 250)
  function flushNavigation() {
    if (!navigating) return
    moved.cancel()
    flushView()
  }
  function navigate(id = '') {
    if (!visible.value || scene.layout.editing.value) return
    selected.value = id
    navigating = true
    void moved()
  }
  watch([() => route.current(), route.request, focus.maximized], () => void moved())
  useResizeObserver(scene.surface, () => void moved())
  watch(
    [() => workspace.pageKey, device],
    () => {
      registered = ''
      send()
    },
    { immediate: true },
  )
  watch(
    visible,
    () => {
      moved.cancel()
      preview.value = ''
      lastAction = ''
      flushView()
    },
    { flush: 'sync' },
  )
  watch(
    [route.canvasId, apiRevision],
    ([canvas, rev], [previous, old]) => {
      selected.value = ''
      preview.value = ''
      lastAction = ''
      navigating =
        rev === old &&
        !!previous &&
        canvas !== previous &&
        workspace.topologyLoaded &&
        visible.value
      if (navigating) void moved()
    },
    { flush: 'post' },
  )
  function interact(event: Event) {
    if (
      !(event.target instanceof Element) ||
      !event.isTrusted ||
      shell.modalOpen ||
      event.target.closest('[role="menu"],.card-header-actions,.drag-handle')
    )
      return
    const id =
      focus.terminal.value?.id ||
      focus.cardId.value ||
      event.target.closest<HTMLElement>('.vue-flow__node')?.dataset.id
    if (id && (isId('terminal', id) || isId('asset', id) || isId('note', id))) activity(id)
  }
  useEventListener(document, ['pointerup', 'keydown'], interact, {
    capture: true,
    passive: true,
  })
  onScopeDispose(() => {
    sequence++
    clearTimeout(retry)
    moved.cancel()
  })
  return {
    peers,
    preview,
    previewed,
    selectPeer,
    link,
    activity,
    navigate,
    interact,
    flushNavigation,
  }
}
