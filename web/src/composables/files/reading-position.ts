import { onScopeDispose, type Ref } from 'vue'
import { useEventListener, useResizeObserver } from '@vueuse/core'
import type { ReadingPosition } from './file-view.ts'

const layoutOf = (element: HTMLElement) =>
  [element.clientWidth, element.clientHeight, element.scrollWidth, element.scrollHeight].join(':')

/**
 * Keeps a text where its reader left off: puts `element` back at `reading` when it or its content
 * takes another size, and saves where the reader scrolls it. The browser moves it too, when a new
 * layout ends before the position; that says nothing about the reader and is not saved.
 */
export function useReadingPosition(
  element: Readonly<Ref<HTMLElement | null | undefined>>,
  content: Readonly<Ref<HTMLElement | null | undefined>>,
  reading: () => ReadingPosition | undefined,
  save: (position: ReadingPosition) => void,
) {
  let frame = 0
  let layout = ''
  /** Where restoring put it, whose one scroll event is not the reader's. */
  let restored: ReadingPosition | undefined
  function restore() {
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(() => {
      frame = 0
      const target = element.value,
        position = reading()
      if (!position || !target?.clientWidth || !target.clientHeight) return
      target.scrollLeft = position.x
      target.scrollTop = position.y
      layout = layoutOf(target)
      restored = { x: target.scrollLeft, y: target.scrollTop }
    })
  }
  function scrolled() {
    const target = element.value
    if (!target || !reading() || frame) return
    if (layoutOf(target) !== layout) return restore()
    const { scrollLeft: x, scrollTop: y } = target
    const own = restored?.x === x && restored.y === y
    restored = undefined
    if (!own) save({ x, y })
  }
  useResizeObserver([element, content], restore)
  useEventListener(element, 'scroll', scrolled, { passive: true })
  onScopeDispose(() => cancelAnimationFrame(frame))
}
