import { computed, ref, shallowRef, watch, onScopeDispose } from 'vue'
import { useEventListener, useResizeObserver, useDebounceFn } from '@vueuse/core'
import { api, apiRevision } from '../../api/api.ts'
import type { DeviceReport, DeviceView } from '../../../../shared/presence.ts'
import { isId } from '../../../../shared/ids.ts'
import { device } from './device.ts'
import type { CanvasScene } from '../canvas/scene/scene.ts'

// Free views describe a rectangle in canvas coordinates. Pages and maximized
// cards identify the object, whose position can differ on this device.
export function deviceRegion({ canvas, view, camera, width, height }: DeviceView) {
  if (!camera || view === 'paged' || canvas.id === 'working-set') return
  width /= camera.zoom
  height /= camera.zoom
  return { x: camera.x - width / 2, y: camera.y - height / 2, width, height }
}

export function visitDeviceView(scene: CanvasScene, view: DeviceView) {
  const canvas = view.canvas.id,
    frameId = view.card?.id ?? ''
  const region = deviceRegion(view)
  if (region) return scene.visit(canvas, { region, frameId })
  if (canvas !== 'working-set' && !view.view)
    return scene.visit(canvas, { fitNodeId: frameId, frameId })

  const { workspace } = scene
  const target = frameId && workspace.allWindows.find((item) => item.window.terminalId === frameId)
  if (
    canvas === 'working-set' &&
    target &&
    !workspace.workingSetEntries.some((item) => item.window.terminalId === frameId)
  )
    return scene.visit('overview', { fitNodeId: frameId, frameId })
  const page = target ? target.runtimeId + '/' + target.window.id : undefined
  return scene.visit(canvas, { view: view.view, page, frameId })
}

export function usePresence(scene: CanvasScene) {
  const { workspace, route, focus, shell, paging, graph } = scene
  const preview = shallowRef<{ id: string; here?: boolean }>()
  const peers = computed(() =>
    workspace.devices
      .filter((d) => d.id !== device.value.id && (d.views.length || d.recent.length))
      .sort(
        (a, b) =>
          Number(!!b.views.length) - Number(!!a.views.length) ||
          a.name.localeCompare(b.name) ||
          a.id.localeCompare(b.id),
      ),
  )
  // Keep hover and click on the same live report, including while a peer moves.
  const previewed = computed(() => {
    const hover = preview.value
    if (!hover) return
    const peer = peers.value.find((d) => d.id === hover.id)
    if (!peer) return
    const canvas = route.canvasId.value
    const view = hover.here
      ? (peer.views.find((v) => v.canvas.id === canvas) ??
        peer.positions.find((v) => v.canvas.id === canvas))
      : (peer.views[0] ?? peer.recent[0])
    return view?.canvas.id === canvas ? { view, color: peer.color } : undefined
  })
  const selected = ref('')
  const visible = computed(
    () => workspace.pageVisible && !shell.featurePage && scene.session.authenticated,
  )
  function current(): DeviceReport['view'] {
    const area = paging.frame()
    if (!area || !route.current()) return null
    const { canvas, camera, view, page } = scene.camera.location()
    const paged =
      page &&
      graph.nodes.value.find(
        (n) => n.type === 'terminal' && n.data.runtimeId + '/' + n.data.windowId === page,
      )
    const id =
      focus.terminal.value?.id || focus.cardId.value || (paged && paged.id) || selected.value
    const node = graph.nodes.value.find((n) => n.id === id)
    const kind = node?.type ?? focus.terminal.value?.type
    const name =
      node?.data.title || node?.data.name || node?.data.asset?.name || node?.data.asset?.filename
    return {
      canvas: { id: canvas, name: scene.name.value },
      camera: focus.maximized.value ? undefined : camera,
      view,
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
  let retry: ReturnType<typeof setTimeout> | undefined
  // Serialize deliberate changes. On hide, send the final view immediately, even on slow links.
  function send(interaction = false) {
    const pageKey = workspace.pageKey
    if (!pageKey) return
    const hidden = !visible.value
    const view = hidden && !interaction ? null : current()
    const profile = device.value
    const report: DeviceReport = {
      pageKey,
      view,
      interaction: !!view && interaction,
      sequence: ++sequence,
      hidden,
    }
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
  function activity(id = '') {
    if (!visible.value || scene.layout.editing.value) return
    navigating = false
    selected.value = id
    const action = route.canvasId.value + '/' + id
    if (lastAction === action && Date.now() - lastAt < 2000) return
    lastAction = action
    lastAt = Date.now()
    send(true)
  }
  function flushView() {
    send(navigating)
    navigating = false
  }
  const moved = useDebounceFn(flushView, 250)
  function navigate(id = '') {
    if (!visible.value || scene.layout.editing.value) return
    selected.value = id
    navigating = true
    void moved()
  }
  watch([() => route.current(), focus.maximized], () => void moved())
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
      lastAction = ''
      flushView()
    },
    { flush: 'sync' },
  )
  watch(
    [route.canvasId, apiRevision],
    ([canvas, rev], [previous, old]) => {
      selected.value = ''
      preview.value = undefined
      lastAction = ''
      navigating =
        rev === old &&
        !!previous &&
        canvas !== previous &&
        workspace.resourcesLoaded &&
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
  useEventListener(document, ['pointerup', 'keydown', 'wheel'], interact, {
    capture: true,
    passive: true,
  })
  onScopeDispose(() => {
    sequence++
    clearTimeout(retry)
    moved.cancel()
  })
  return { peers, preview, previewed, activity, navigate }
}
