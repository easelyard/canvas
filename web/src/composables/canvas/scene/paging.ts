import { computed, nextTick, ref, shallowRef } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  adjacentPage,
  pageViewport,
  retainPage,
  type OverviewPage,
  type PageDirection,
} from '../../../utils/canvas/overview-paging.ts'
import { ringNeighbour } from '../../../utils/canvas/ring-layout.ts'
import { uiZoom } from '../../ui-scale.ts'
import type { CanvasScene } from './scene.ts'

/** One window fills the view at a time: Overview's optional mode, and the working set always. */
export function useCanvasPaging(scene: CanvasScene) {
  const { t } = useI18n()
  const { nodes, findNode } = scene.flow
  /** Overview's own choice; the working set is always shown window by window. */
  const overviewPaged = ref(false)
  const active = computed(
    () =>
      scene.kind.value === 'working-set' ||
      (scene.kind.value === 'overview' && overviewPaged.value),
  )
  const current = shallowRef<OverviewPage>()
  // Vertical navigation keeps its intended column even when a short row clamps it.
  const preferredX = ref<number>()
  const pages = computed<OverviewPage[]>(() => {
    // The ring follows read order, independent of the stable DOM order of its cards.
    const ring = scene.kind.value === 'working-set'
    const ordered = ring
      ? Array.from(scene.workspace.workingSetIds, (id) => findNode(id)).filter((node) => !!node)
      : nodes.value.filter(
          (node) => node.type === 'terminal' || (node.type === 'create' && node.data.nativeSpaceId),
        )
    return ordered.map((node) => ({
      id: node.id,
      // A space may wrap into several visual rows; cards in one row share their y.
      row: ring ? 'ring' : String(node.position.y),
      ...node.position,
      width: node.data.width,
      height: node.data.height,
    }))
  })
  const arrows = {
    left: { key: 'ArrowLeft', label: 'app.previousWindow', icon: 'i-lucide-chevron-left' },
    up: { key: 'ArrowUp', label: 'app.previousSpace', icon: 'i-lucide-chevron-up' },
    down: { key: 'ArrowDown', label: 'app.nextSpace', icon: 'i-lucide-chevron-down' },
    right: { key: 'ArrowRight', label: 'app.nextWindow', icon: 'i-lucide-chevron-right' },
  } as const
  /** The ring only has a previous and a next window. */
  const directions = computed(() =>
    (scene.kind.value === 'working-set'
      ? (['left', 'right'] as const)
      : (['left', 'up', 'down', 'right'] as const)
    ).map((direction) => ({
      direction,
      key: arrows[direction].key,
      label: t(arrows[direction].label),
      icon: arrows[direction].icon,
    })),
  )

  /** The canvas's size in interface pixels, as the camera counts (useCanvasCamera). */
  function frame() {
    const element = scene.surface.value
    return element?.clientWidth && element.clientHeight
      ? { width: element.clientWidth / uiZoom.value, height: element.clientHeight / uiZoom.value }
      : undefined
  }
  function select(page: OverviewPage | undefined) {
    current.value = page
    preferredX.value = page ? page.x + page.width / 2 : undefined
    pin()
  }
  /** The window on screen keeps its place when the ring around it re-forms. */
  function pin() {
    if (scene.kind.value !== 'working-set') return
    scene.graph.pinRing(findNode(current.value?.id))
  }
  function neighbor(direction: PageDirection) {
    const id = current.value?.id || ''
    if (scene.kind.value === 'working-set')
      return direction === 'left' || direction === 'right'
        ? ringNeighbour(pages.value, id, direction === 'right' ? 1 : -1)
        : undefined
    return adjacentPage(pages.value, id, direction, preferredX.value)
  }
  /** Centre the current window, keeping it through sorting, moves and removal. */
  async function fit(animate = false, record = animate) {
    scene.camera.resetGesture()
    const bounds = frame()
    if (!active.value || scene.focus.terminal.value || !bounds) return
    const initial = current.value
      ? pages.value
      : pages.value.filter((page) => !page.id.startsWith('create-'))
    const page = retainPage(
      initial.length ? initial : pages.value,
      current.value?.id || '',
      current.value,
      scene.camera.view(),
      bounds,
    )
    if (page?.id !== current.value?.id || preferredX.value === undefined) select(page)
    else current.value = page
    if (!page) return
    if (!(await scene.camera.panTo(pageViewport(page, bounds), animate))) return false
    if (record) scene.camera.landed(page.id)
    else if (!animate) void scene.camera.save()
    return true
  }
  function move(direction: PageDirection) {
    if (!active.value || scene.focus.terminal.value) return
    const horizontal = direction === 'left' || direction === 'right'
    if (horizontal || preferredX.value === undefined) select(current.value)
    const page = neighbor(direction)
    if (!page) return
    scene.focus.clearContent()
    scene.windows.cancelReveal()
    if (horizontal) select(page)
    else {
      current.value = page
      pin()
    }
    void fit(true)
  }
  /** Switch Overview between the free camera and window-by-window browsing. */
  async function toggle() {
    scene.focus.clearContent()
    scene.camera.resetGesture()
    preferredX.value = undefined
    if (!overviewPaged.value) await scene.camera.save()
    overviewPaged.value = !overviewPaged.value
    await nextTick()
    if (active.value) await fit(true)
    else await scene.camera.restore(true)
  }
  function showWindow(target: { id: string }) {
    select(pages.value.find((page) => page.id === target.id))
  }
  function reset(paged = false) {
    overviewPaged.value = paged
    current.value = undefined
    preferredX.value = undefined
  }

  return {
    overviewPaged,
    active,
    current,
    pages,
    directions,
    frame,
    select,
    showWindow,
    neighbor,
    fit,
    move,
    toggle,
    reset,
    forgetColumn() {
      preferredX.value = undefined
    },
  }
}
export type CanvasPaging = ReturnType<typeof useCanvasPaging>
