import { computed, type Ref } from 'vue'
import { useElementSize } from '@vueuse/core'
import { headerShortcuts, type HeaderOrder } from '../utils/header-capacity.ts'

/**
 * Whether each of a header's shortcuts shows on it, rather than in its menu: on a touch header,
 * those the width of its actions (the trailing half) holds; elsewhere, all of them. Every header
 * with a menu decides by this one rule.
 */
export function useHeaderCapacity(
  actions: Readonly<Ref<HTMLElement | null | undefined>>,
  options: {
    touch: () => boolean
    shortcuts: () => readonly string[]
    order?: () => HeaderOrder
  },
) {
  const { width } = useElementSize(
    computed(() => (options.touch() ? actions.value : undefined)),
    undefined,
    { box: 'content-box' },
  )
  const shown = computed(() =>
    headerShortcuts(width.value, options.shortcuts(), options.order?.() ?? options.shortcuts()),
  )
  return (key: string) => !options.touch() || shown.value.has(key)
}
