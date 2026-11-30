import { computed, onScopeDispose, shallowRef, watch, type Ref } from 'vue'

// Card menus share one local owner, including when focus stays in a mobile input. A card whose
// menu is open stays active, as a window does while its own menu is open: focus moves into the
// menu, which is not inside the card, so the card would otherwise lose its frame and header colour
// the moment the menu opens. The card is read from the menu's trigger.
const owner = shallowRef<{ id: symbol; card?: Element }>()
export const cardMenuOpen = computed(() => owner.value !== undefined)

/** Whether the menu open now belongs to `card`. */
export const holdsCardMenu = (card: Element | undefined) => !!card && owner.value?.card === card

export function useCardMenu(trigger: Ref<HTMLElement | undefined>) {
  const id = Symbol('card menu')
  const open = computed({
    get: () => owner.value?.id === id,
    set: (value: boolean) => {
      if (value)
        owner.value = {
          id,
          card: trigger.value?.closest('[data-card-root]') ?? undefined,
        }
      else if (owner.value?.id === id) owner.value = undefined
    },
  })
  // A trigger moved to another card (maximize, restore) keeps its menu on the card it is in now.
  watch(trigger, () => {
    if (open.value) open.value = true
  })
  onScopeDispose(() => {
    open.value = false
  })
  return open
}
