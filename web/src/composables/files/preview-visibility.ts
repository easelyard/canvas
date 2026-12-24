import { shallowRef, watch, type Ref } from 'vue'

/** Observe the viewport that actually contains the preview, including a detached card. */
export function usePreviewVisibility(
  root: Readonly<Ref<HTMLElement | null | undefined>>,
  { once = false, rootMargin = '0px' } = {},
) {
  const visible = shallowRef(false)
  watch(
    root,
    (element, _, onCleanup) => {
      if (!element) return
      const view = element.ownerDocument.defaultView!
      const observer = new view.IntersectionObserver(
        (entries) => {
          visible.value = entries.at(-1)!.isIntersecting
          if (once && visible.value) observer.disconnect()
        },
        { rootMargin },
      )
      observer.observe(element)
      onCleanup(() => observer.disconnect())
    },
    { flush: 'post' },
  )
  return visible
}
