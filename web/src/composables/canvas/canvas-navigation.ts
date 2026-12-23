import { t } from '../../plugins/i18n.ts'
import { nextTick, onBeforeUnmount, ref, shallowRef, watch, type Ref } from 'vue'
import { useEventListener } from '@vueuse/core'
import type { PanModifier } from '../../stores/view.ts'
import { touchViewport, type TouchPosition } from '../mobile-layout.ts'
import { canvasFrame, preserveCanvasCenter, type CanvasFrame } from '../viewport.ts'
import {
  PageWheelGesture,
  swipePage,
  pageDragOffset,
  PAGE_GESTURE_IDLE_MS,
  type PageDirection,
} from '../../utils/canvas/overview-paging.ts'
import { WheelOwner } from '../../utils/wheel-owner.ts'
import { cardKey, cardPressed } from './card-activation.ts'

type Viewport = { x: number; y: number; zoom: number }
export function useCanvasNavigation(options: {
  surface: Ref<HTMLElement | undefined>
  getCanvasId(): string
  getViewport(): Viewport
  setViewport(viewport: Viewport): Promise<unknown>
  panBy(delta: { x: number; y: number }): void
  select(event: PointerEvent): void
  panModifier(): PanModifier
  saveViewport(): void
  blocked(): boolean
  beforeFullscreen(): void
  onError(reason: unknown): void
  mobile(): boolean
  editing?(): boolean
  gestureCancelled?(): void
  onNavigate?(): void
  onContentWheel?(event: WheelEvent): void
  paging?: {
    enabled(): boolean
    canMove(direction: PageDirection): boolean
    move(direction: PageDirection): void
    recenter(animate?: boolean): Promise<unknown>
  }
}) {
  const { surface } = options
  const fullscreen = ref(false)
  const panReady = ref(false)
  const panning = shallowRef<{ pointerId: number; x: number; y: number }>()
  let layoutTouch: { id: number; x: number; y: number; moved: boolean; ended?: boolean } | undefined
  let previous:
    | { canvasId: string; viewport: Viewport; width: number; height: number; frame?: CanvasFrame }
    | undefined
  let changing = false
  let gesture:
    | {
        count: number
        viewport: Viewport
        point: TouchPosition
        distance: number
        paged: boolean
        multi: boolean
        latest: TouchPosition
        axis?: 'x' | 'y'
      }
    | undefined
  const pageWheel = new PageWheelGesture()
  const wheelOwner = new WheelOwner<HTMLElement>()
  let moved = false
  let suppressClickUntil = 0
  let lastTouch: TouchPosition | undefined

  let preview: { base: Viewport; x: number; y: number } | undefined
  let previewFrame = 0
  let pageSettle: ReturnType<typeof setTimeout> | undefined

  // Invalidate delayed writes before any external camera change. Keep a consumed
  // wheel gesture consumed, so its momentum cannot advance the next window.
  function resetPagingFeedback() {
    const active = !!preview
    clearTimeout(pageSettle)
    pageSettle = undefined
    cancelAnimationFrame(previewFrame)
    previewFrame = 0
    preview = undefined
    if (pageWheel.pending) pageWheel.block()
    if (gesture?.paged) gesture.multi = true
    return active
  }
  function cancelFeedback(animate = true) {
    if (resetPagingFeedback() && options.paging?.enabled()) void options.paging.recenter(animate)
  }
  function flushPreview() {
    cancelAnimationFrame(previewFrame)
    previewFrame = 0
    if (!preview || !options.paging?.enabled() || options.blocked()) return
    void options.setViewport({
      ...preview.base,
      x: preview.base.x + preview.x,
      y: preview.base.y + preview.y,
    })
  }
  function previewPage(x: number, y: number) {
    if (!surface.value || !options.paging?.enabled()) return
    const horizontal = Math.abs(x) > Math.abs(y)
    const direction = horizontal ? (x > 0 ? 'right' : 'left') : y > 0 ? 'down' : 'up'
    const offset = pageDragOffset(
      x,
      y,
      horizontal ? surface.value.clientWidth : surface.value.clientHeight,
      !options.paging.canMove(direction),
    )
    preview ??= { base: { ...options.getViewport() }, x: 0, y: 0 }
    Object.assign(preview, offset)
    if (!previewFrame) previewFrame = requestAnimationFrame(flushPreview)
  }
  function finishPage(direction?: PageDirection) {
    flushPreview()
    resetPagingFeedback()
    if (direction && options.paging?.canMove(direction)) options.paging.move(direction)
    else if (options.paging?.enabled()) void options.paging.recenter(true)
  }
  watch(
    [
      options.getCanvasId,
      () => options.paging?.enabled(),
      options.blocked,
      options.mobile,
      options.panModifier,
    ],
    () => {
      endPan()
      panReady.value = false
      wheelOwner.reset()
      if (layoutTouch) {
        options.gestureCancelled?.()
        layoutTouch = undefined
      }
      cancelFeedback(false)
      if (!options.paging?.enabled()) {
        pageWheel.reset()
        gesture = undefined
      }
    },
    { flush: 'sync' },
  )

  function touchPosition(touches: TouchList) {
    const box = surface.value!.getBoundingClientRect()
    const first = touches[0]!,
      second = touches[1]
    return {
      count: Math.min(2, touches.length),
      point: {
        x: (second ? (first.clientX + second.clientX) / 2 : first.clientX) - box.left,
        y: (second ? (first.clientY + second.clientY) / 2 : first.clientY) - box.top,
      },
      distance: second
        ? Math.hypot(second.clientX - first.clientX, second.clientY - first.clientY)
        : 0,
    }
  }
  function touchStart(event: TouchEvent) {
    if (!options.mobile() || options.blocked() || !surface.value || !event.touches.length) return
    const target = event.target instanceof Element ? event.target : undefined
    if (
      options.editing?.() &&
      !gesture &&
      target?.closest('.card-layout-mask, .layout-resize-control')
    ) {
      if (!layoutTouch && event.touches.length === 1) {
        const first = event.touches[0]!
        layoutTouch = { id: first.identifier, x: first.clientX, y: first.clientY, moved: false }
        return
      }
      if (layoutTouch?.moved) {
        event.stopPropagation()
        return
      }
      if (event.touches.length > 1) {
        options.gestureCancelled?.()
        layoutTouch = undefined
        event.stopPropagation()
      }
    }
    // A fresh touch is an independent tap, even immediately after panning.
    if (!gesture && event.touches.length === 1) suppressClickUntil = 0
    if (
      !gesture &&
      !target?.closest('.terminal-preview-button, .overview-create') &&
      target?.closest('button, a, input, select, .file-preview-host')
    )
      return
    if (!gesture) {
      moved = false
      if (options.paging?.enabled()) {
        // Freeze any returning camera where the finger actually landed.
        const base = { ...options.getViewport() }
        resetPagingFeedback()
        void options.setViewport(base)
        preview = { base, x: 0, y: 0 }
      } else options.onNavigate?.()
    }
    const position = touchPosition(event.touches)
    if (gesture?.paged) {
      if (position.count > 1) {
        gesture.multi = true
        moved = true
        suppressClickUntil = performance.now() + 500
        cancelFeedback()
      }
      return
    }
    gesture = {
      ...position,
      viewport: { ...options.getViewport() },
      paged: !!options.paging?.enabled(),
      multi: position.count > 1,
      latest: position.point,
    }
    if (gesture.count > 1) {
      moved = true
      suppressClickUntil = performance.now() + 500
      if (gesture.paged) cancelFeedback()
    }
  }
  function touchMove(event: TouchEvent) {
    if (layoutTouch) {
      const finger = [...event.touches].find((touch) => touch.identifier === layoutTouch!.id)
      if (layoutTouch.ended || !finger || event.touches.length > 1) {
        event.preventDefault()
        event.stopPropagation()
        return
      }
      layoutTouch.moved ||=
        Math.hypot(finger.clientX - layoutTouch.x, finger.clientY - layoutTouch.y) >= 6
      return
    }
    if (
      !gesture ||
      !options.mobile() ||
      options.blocked() ||
      !surface.value ||
      !event.touches.length
    )
      return
    const current = touchPosition(event.touches)
    if (gesture.paged) {
      gesture.latest = current.point
      gesture.multi ||= current.count > 1
      const dx = gesture.point.x - current.point.x,
        dy = gesture.point.y - current.point.y
      if (!gesture.axis && Math.max(Math.abs(dx), Math.abs(dy)) >= 8)
        gesture.axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y'
      if (gesture.multi) cancelFeedback()
      else previewPage(gesture.axis === 'y' ? 0 : dx, gesture.axis === 'x' ? 0 : dy)
      if (
        Math.hypot(current.point.x - gesture.point.x, current.point.y - gesture.point.y) >= 6 ||
        gesture.multi
      ) {
        moved = true
        suppressClickUntil = performance.now() + 500
        event.preventDefault()
        event.stopPropagation()
      }
      return
    }
    if (current.count !== gesture.count) {
      gesture = { ...gesture, ...current, viewport: { ...options.getViewport() } }
      return
    }
    if (
      !moved &&
      current.count === 1 &&
      Math.hypot(current.point.x - gesture.point.x, current.point.y - gesture.point.y) < 6
    )
      return
    moved = true
    suppressClickUntil = performance.now() + 500
    event.preventDefault()
    event.stopPropagation()
    options.onNavigate?.()
    void options.setViewport(
      touchViewport(
        gesture.viewport,
        gesture.point,
        current.point,
        gesture.distance,
        current.distance,
      ),
    )
  }
  function touchEnd(event: TouchEvent) {
    if (layoutTouch) {
      if (layoutTouch.moved) suppressClickUntil = performance.now() + 500
      if (![...event.touches].some((touch) => touch.identifier === layoutTouch!.id))
        layoutTouch.ended = true
      if (!event.touches.length) layoutTouch = undefined
      return
    }
    if (!gesture) return
    const paged = gesture.paged
    if (paged && event.touches.length) return
    if (moved) {
      suppressClickUntil = performance.now() + 500
      const ended = event.changedTouches[0]
      if (ended) lastTouch = { x: ended.clientX, y: ended.clientY }
    }
    if (paged) {
      const direction =
        !gesture.multi &&
        swipePage(
          gesture.axis === 'y' ? 0 : gesture.latest.x - gesture.point.x,
          gesture.axis === 'x' ? 0 : gesture.latest.y - gesture.point.y,
        )
      gesture = undefined
      if (preview && options.paging?.enabled() && !options.blocked())
        finishPage(direction || undefined)
      return
    }
    gesture =
      event.touches.length && surface.value
        ? { ...gesture, ...touchPosition(event.touches), viewport: { ...options.getViewport() } }
        : undefined
  }
  function touchCancel() {
    if (layoutTouch) {
      options.gestureCancelled?.()
      layoutTouch = undefined
    }
    if (gesture && moved && !gesture.paged) options.saveViewport()
    gesture = undefined
    cancelFeedback()
  }
  function click(event: MouseEvent) {
    const target = event.target instanceof Element ? event.target : undefined
    if (
      !target?.closest('.terminal-preview-button, .overview-create') &&
      target?.closest('button, a, input, select')
    )
      return
    if (
      options.mobile() &&
      event.detail > 0 &&
      lastTouch &&
      performance.now() < suppressClickUntil &&
      Math.hypot(event.clientX - lastTouch.x, event.clientY - lastTouch.y) < 24
    ) {
      event.preventDefault()
      event.stopImmediatePropagation()
    }
  }

  function panKey(event: KeyboardEvent | MouseEvent) {
    return (
      event.altKey &&
      !event.metaKey &&
      options.panModifier() === (event.ctrlKey ? 'ctrl-alt' : 'alt') &&
      !options.mobile() &&
      !options.paging?.enabled() &&
      !options.blocked()
    )
  }
  useEventListener(
    window,
    ['keydown', 'keyup'],
    (event) => {
      panReady.value = panKey(event)
    },
    { capture: true },
  )

  function panMove(event: PointerEvent) {
    const drag = panning.value
    if (!drag || event.pointerId !== drag.pointerId) return
    options.panBy({ x: event.clientX - drag.x, y: event.clientY - drag.y })
    drag.x = event.clientX
    drag.y = event.clientY
  }
  function endPan() {
    const id = panning.value?.pointerId
    if (id !== undefined && surface.value?.hasPointerCapture(id))
      surface.value.releasePointerCapture(id)
    panning.value = undefined
  }

  // Paged views reserve the wheel for navigation until a card is active.
  function contentOwnsWheel(body: HTMLElement, event: WheelEvent) {
    if (event.ctrlKey || !document.hasFocus() || body.closest('[inert]')) return false
    if (
      body.matches('.terminal-host') &&
      (event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY))
    )
      return false
    if (
      body.matches('.terminal-host, .terminal-drop-down, .note-content, [data-preview-kind="text"]')
    )
      return !options.paging?.enabled() || !!body.closest('.card-active')
    return body.dataset.contentActive === 'true'
  }
  function wheel(event: WheelEvent) {
    if (options.blocked() || !surface.value) {
      cancelFeedback(false)
      return
    }
    const target = event.target instanceof Element ? event.target : undefined
    const body = target?.closest<HTMLElement>('.card-content')
    const pan = panKey(event)
    const zooming = event.ctrlKey && !pan
    const active = !pan && body && contentOwnsWheel(body, event)
    const owner = wheelOwner.resolve(active ? body : null, performance.now(), zooming)
    if (owner) {
      cancelFeedback()
      // Keep native scrolling within this body; never transfer its tail elsewhere.
      if (owner === body && active) options.onContentWheel?.(event)
      else {
        event.preventDefault()
        event.stopPropagation()
      }
      return
    }
    event.preventDefault()
    event.stopPropagation()
    const box = surface.value.getBoundingClientRect()
    const unit = event.deltaMode === 1 ? 20 : event.deltaMode === 2 ? box.height : 1
    const horizontal = event.shiftKey && !event.deltaX
    const dx = (horizontal ? event.deltaY : event.deltaX) * unit
    const dy = (horizontal ? 0 : event.deltaY) * unit
    if (options.paging?.enabled()) {
      // Pinch is deliberately inert in paging mode, including its wheel tail.
      if (event.ctrlKey) {
        cancelFeedback()
        pageWheel.block(performance.now())
        return
      }
      const now = performance.now()
      if (pageWheel.isIdle(now)) {
        flushPreview()
        pageWheel.reset()
        resetPagingFeedback()
      }
      const direction = pageWheel.consume(dx, dy, now)
      if (direction || pageWheel.pending) {
        const offset = pageWheel.displacement
        previewPage(offset.x, offset.y)
        if (direction) finishPage(direction)
        else {
          clearTimeout(pageSettle)
          pageSettle = setTimeout(() => {
            pageWheel.reset()
            cancelFeedback()
          }, PAGE_GESTURE_IDLE_MS)
        }
      }
      return
    }
    pageWheel.reset()
    options.onNavigate?.()
    if (zooming) {
      const current = options.getViewport()
      const zoom = Math.max(0.08, Math.min(2, current.zoom * 2 ** (-event.deltaY * unit * 0.002)))
      const scale = zoom / current.zoom
      const x = event.clientX - box.left,
        y = event.clientY - box.top
      void options.setViewport({
        zoom,
        x: x - (x - current.x) * scale,
        y: y - (y - current.y) * scale,
      })
    } else {
      options.panBy({ x: -dx, y: -dy })
    }
  }

  async function settle() {
    await nextTick()
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
  }
  async function restore() {
    if (!fullscreen.value) return
    options.onNavigate?.()
    const saved = previous
    previous = undefined
    resetPagingFeedback()
    fullscreen.value = false
    await settle()
    if (options.paging?.enabled()) await options.paging.recenter()
    else if (saved?.canvasId === options.getCanvasId()) {
      const frame = canvasFrame(surface.value)
      await options.setViewport(
        options.mobile() && frame
          ? preserveCanvasCenter(saved.viewport, saved.frame, frame)
          : saved.viewport,
      )
    }
    options.saveViewport()
  }
  async function exitFullscreen() {
    try {
      if (document.fullscreenElement === document.documentElement) await document.exitFullscreen()
    } catch {
      /* The browser may already have left fullscreen. */
    }
    await restore()
  }
  async function toggleFullscreen() {
    if (changing) return
    changing = true
    try {
      if (fullscreen.value) {
        await exitFullscreen()
        return
      }
      if (!surface.value) return
      cancelFeedback(false)
      options.beforeFullscreen()
      previous = {
        canvasId: options.getCanvasId(),
        viewport: { ...options.getViewport() },
        width: surface.value.clientWidth,
        height: surface.value.clientHeight,
        frame: options.mobile() ? canvasFrame(surface.value) : undefined,
      }
      fullscreen.value = true
      // Fullscreen the document so the app can still follow the visual viewport:
      // browsers force non-root fullscreen elements to fill the layout viewport.
      // Invoke before yielding to retain the original tap's user activation.
      try {
        await document.documentElement.requestFullscreen?.({ navigationUI: 'hide' })
        if (document.fullscreenElement !== document.documentElement)
          throw new Error('Fullscreen unavailable')
      } catch {
        options.onError(t('app.fullscreenDenied'))
      }
      if (!fullscreen.value) {
        await exitFullscreen()
        return
      }
      await settle()
      if (fullscreen.value && options.paging?.enabled()) await options.paging.recenter()
      else if (previous && fullscreen.value)
        await options.setViewport({
          ...previous.viewport,
          x: previous.viewport.x + (surface.value.clientWidth - previous.width) / 2,
          y: previous.viewport.y + (surface.value.clientHeight - previous.height) / 2,
        })
    } finally {
      changing = false
    }
  }
  function fullscreenChanged() {
    if (!document.fullscreenElement) void restore()
  }
  function escape(event: KeyboardEvent) {
    if (
      event.key === 'Escape' &&
      fullscreen.value &&
      !document.fullscreenElement &&
      !options.blocked()
    ) {
      event.preventDefault()
      event.stopImmediatePropagation()
      void restore()
    }
  }
  function interacted() {
    wheelOwner.reset()
    cancelFeedback()
    pageWheel.reset()
  }
  function pointerDown(event: PointerEvent) {
    interacted()
    const host = surface.value
    const target = event.target instanceof Element ? event.target : undefined
    if (
      event.button === 0 &&
      event.pointerType === 'mouse' &&
      panKey(event) &&
      target?.closest('.vue-flow') &&
      host?.contains(target)
    ) {
      // Capture on the stage before the card can claim focus, mark a pane read or start a drag.
      event.preventDefault()
      event.stopPropagation()
      host.setPointerCapture(event.pointerId)
      panning.value = { pointerId: event.pointerId, x: event.clientX, y: event.clientY }
      options.onNavigate?.()
      return
    }
    options.select(event)
    const active = document.activeElement
    const body = active instanceof HTMLElement ? active.closest('.card-content') : null
    // The card's whole canvas frame counts as the card, its resize edges included.
    const root = body?.closest('[data-card-root]'),
      card = root?.closest('.vue-flow__node') ?? root
    if (
      !options.mobile() &&
      body &&
      active instanceof HTMLElement &&
      target &&
      !body.contains(target) &&
      !target.closest('[data-preserve-content-focus]') &&
      !(card && card.contains(target))
    )
      active.blur()
    cardPressed(event, options.mobile())
  }
  function blur() {
    endPan()
    panReady.value = false
    wheelOwner.reset()
    cancelFeedback(false)
  }
  useEventListener(document, 'fullscreenchange', fullscreenChanged)
  useEventListener(document, 'pointerdown', pointerDown, true)
  useEventListener(document, 'keydown', cardKey, true)
  useEventListener(document, ['focusin', 'keydown'], interacted, true)
  useEventListener(window, 'keydown', escape, true)
  useEventListener(window, 'blur', blur)
  onBeforeUnmount(() => {
    resetPagingFeedback()
    void exitFullscreen()
  })
  return {
    fullscreen,
    panReady,
    panning,
    panMove,
    endPan,
    resetPagingFeedback,
    wheel,
    touchStart,
    touchMove,
    touchEnd,
    touchCancel,
    click,
    toggleFullscreen,
    exitFullscreen,
  }
}
