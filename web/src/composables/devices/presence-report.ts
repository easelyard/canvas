import { computed, ref, watch, onScopeDispose } from 'vue'
import { useEventListener, useResizeObserver, useDebounceFn } from '@vueuse/core'
import { api, apiRevision } from '../../api/api.ts'
import type { DeviceProfile, DeviceReport } from '../../../../shared/presence.ts'
import { isId } from '../../../../shared/ids.ts'
import { cardName } from '../../utils/canvas/card-name.ts'
import { device } from './device.ts'
import type { CanvasScene } from '../canvas/scene/scene.ts'

function createSender(
  workspace: CanvasScene['workspace'],
  route: CanvasScene['route'],
  visible: { readonly value: boolean },
  current: () => DeviceReport['view'],
  profile: () => DeviceProfile,
) {
  let sequence = 0,
    registered = ''
  let queue = Promise.resolve()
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
    const currentProfile = profile()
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
      if (registered !== pageKey) report.profile = currentProfile
      try {
        await api('/api/presence', {
          method: 'POST',
          body: JSON.stringify(report),
          keepalive: hidden,
          signal: AbortSignal.timeout(6000),
        })
        if (unsent === report) unsent = undefined
        if (report.profile && profile() === currentProfile) registered = pageKey
      } catch {
        if (report.sequence === sequence && workspace.pageKey === pageKey && visible.value)
          retry = setTimeout(() => void post(), 1500)
      }
    }
    clearTimeout(retry)
    if (hidden) void post()
    else queue = queue.then(post)
  }
  function stop() {
    sequence++
    clearTimeout(retry)
  }
  function reset() {
    registered = ''
  }
  return { send, stop, reset }
}

function interactionTarget(
  event: Event,
  modalOpen: boolean,
  pipId: string | undefined,
  focusId: string | undefined,
) {
  // A picture-in-picture document has its own Element class, so look for the method instead.
  const target = event.target as Element | null
  if (
    !target?.closest ||
    !event.isTrusted ||
    modalOpen ||
    target.closest('[role="menu"],.card-header-actions,.drag-handle')
  )
    return
  const id = pipId || focusId || target.closest<HTMLElement>('.vue-flow__node')?.dataset.id
  if (id && (isId('terminal', id) || isId('asset', id) || isId('note', id))) return id
}

/** Tells the server, and through it the other devices, what this page shows. */
export function usePresenceReport(scene: CanvasScene) {
  const { workspace, route, focus, shell, paging } = scene
  const selected = ref('')
  /** The card shown in the picture-in-picture window, while that window has focus. */
  const pipNode = computed(() => (scene.pip.focused.value ? scene.pip.card.value : undefined))
  const visible = computed(
    () =>
      (!!pipNode.value || (workspace.pageVisible && !shell.featurePage)) &&
      scene.session.authenticated,
  )
  function pipName(pip: NonNullable<typeof pipNode.value>) {
    if (pip.type === 'note') return pip.title
    if (pip.type === 'asset') return pip.asset.name
    return workspace.terminalFor(pip.id)?.window.name
  }
  function shownCard(id: string | undefined, kind: string | undefined, name: string | undefined) {
    if (!id || !kind || !['terminal', 'note', 'asset'].includes(kind)) return undefined
    return { id, kind: kind as 'terminal' | 'note' | 'asset', name: name?.slice(0, 500) }
  }
  function shownCanvas(source: string | undefined, canvas: string) {
    return source
      ? { id: source, name: workspace.canvasName(source) }
      : { id: canvas, name: scene.name.value }
  }
  const shownId = (pip: { id: string } | undefined, page: string | undefined) =>
    pip?.id || focus.node.value?.id || (paging.active.value ? page : selected.value)
  const shownCamera = (
    camera: ReturnType<CanvasScene['camera']['location']>['camera'],
    pip: unknown,
  ) => (scene.custom.value && !focus.maximized.value && !pip ? camera : undefined)
  function current(): DeviceReport['view'] {
    const area = paging.frame()
    if (!area || !route.current()) return null
    const { canvas, camera, page } = scene.camera.location()
    const pip = pipNode.value
    const id = shownId(pip, page)
    const node = pip ? undefined : scene.nodes.find(id)
    const kind = pip?.type ?? node?.type ?? focus.node.value?.type
    const source = pip && scene.pip.current.value?.source
    const name = pip ? pipName(pip) : node && cardName(node)
    return {
      canvas: shownCanvas(source, canvas),
      camera: shownCamera(camera, pip),
      ...area,
      card: shownCard(id, kind, name),
    }
  }

  let lastAction = '',
    lastAt = 0
  let navigating = false
  const sender = createSender(workspace, route, visible, current, () => device.value)
  const send = sender.send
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
  watch([() => route.current(), route.request, focus.maximized, pipNode], () => void moved())
  useResizeObserver(scene.surface, () => void moved())
  watch(
    [() => workspace.pageKey, device],
    () => {
      sender.reset()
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
    const id = interactionTarget(event, shell.modalOpen, pipNode.value?.id, focus.node.value?.id)
    if (id) activity(id)
  }
  useEventListener(document, ['pointerup', 'keydown'], interact, {
    capture: true,
    passive: true,
  })
  // Work in the picture-in-picture window is work on this page.
  watch(
    () => scene.pip.current.value?.target.document,
    (pipDocument, _, onCleanup) => {
      if (!pipDocument) return
      for (const type of ['pointerup', 'keydown'] as const)
        pipDocument.addEventListener(type, interact, { capture: true, passive: true })
      onCleanup(() => {
        for (const type of ['pointerup', 'keydown'] as const)
          pipDocument.removeEventListener(type, interact, { capture: true })
      })
    },
    { flush: 'post' },
  )
  onScopeDispose(() => {
    sender.stop()
    moved.cancel()
  })
  return { activity, navigate, interact, flushNavigation }
}
