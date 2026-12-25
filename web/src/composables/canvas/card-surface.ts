// One surface for everything a card opens: a menu, a popover or a picker. A press on the card's
// body stops where it starts (v-card-control), so the runtime's own outside listener never sees
// it: dismissal has to run on the document's capture phase, before the card's handler stops the
// press. Only one card surface is open at a time, a menu returns focus where it came from, a touch
// header keeps a focused input and its input method, and a menu with a checkbox keeps room for its
// check so ticking it never resizes the menu.
//
// The surface also owns the two settings every card menu must agree on, in its `surface` bindings:
// it is never modal (a card menu leaves the page behind it live, so the press that dismisses it
// still acts where it lands), and it follows its trigger every frame (a card moves on the canvas,
// and a menu that only reacts to scroll and layout shifts lags behind it in steps).
import { computed, ref } from 'vue'
import { unrefElement, useEventListener, type MaybeComputedElementRef } from '@vueuse/core'
import type { DropdownMenuItem, DropdownMenuProps } from '@nuxt/ui/components/DropdownMenu.vue'
import { cardMenuOpen, useCardMenu } from './card-menu.ts'
import { elementOf } from './card-focus.ts'
import { useCardWindow } from '../document-focus.ts'
import { rememberOrigins } from '../focus-origins.ts'
import { usePointerDismiss } from '../pointer-dismiss.ts'

type Content = NonNullable<DropdownMenuProps['content']>
type Ui = NonNullable<DropdownMenuProps['ui']>

/** Whether any item of a menu, a group's or a submenu's, is a checkbox. */
export function menuHasCheckbox(items: unknown): boolean {
  if (Array.isArray(items)) return items.some(menuHasCheckbox)
  if (!items || typeof items !== 'object') return false
  const item = items as DropdownMenuItem
  return item.type === 'checkbox' || menuHasCheckbox(item.children)
}

/**
 * A menu's theme: a menu with a checkbox keeps room for its check in every item, so ticking it
 * never changes the menu's width. A menu without one is left as it was.
 */
export function menuUiFor(ui: Ui | undefined, items: unknown): Ui | undefined {
  if (!menuHasCheckbox(items)) return ui
  return { ...ui, itemTrailing: [ui?.itemTrailing, 'min-w-4'].filter(Boolean).join(' ') }
}

/**
 * The props a card menu or popover binds when it is a card surface. It is never modal — the page
 * behind a card menu stays live, and a press outside reaches what it lands on, so a press on a
 * terminal leaves the terminal focused. Its content follows the trigger every frame: a card moves
 * on the canvas, and the trigger's layout observers only fire on scroll and settled layout, which
 * would let the menu trail it in steps. A call site may say where the menu sits (side, align,
 * offsets), never how it follows.
 */
export function cardSurfaceProps(
  open: boolean,
  update: (open: boolean) => void,
  content: Content | undefined,
  ui: Ui | undefined,
) {
  return {
    open,
    'onUpdate:open': update,
    modal: false,
    content: { ...content, updatePositionStrategy: 'always' as const },
    ui,
  }
}

export interface CardSurfaceOptions {
  /** The element that opens it: a press on it toggles, and is not an outside press. */
  trigger: MaybeComputedElementRef
  /** A touch layout keeps the focused input and its input method. */
  mobile?: () => boolean
  /** A menu's items: a checkbox item reserves the room its check needs. */
  items?: () => unknown
  /** Content props to start from: side, align, offsets, classes. */
  content?: Content
  /** Theme classes to start from, static or by the layout it is shown in. */
  ui?: Ui | (() => Ui | undefined)
  /** A press that must not move focus: a slider opened by pointer, a touch header. */
  keepFocus?: () => boolean
}

export function useCardSurface(options: CardSurfaceOptions) {
  const { document } = useCardWindow()
  const open = useCardMenu()
  const menuElement = ref<HTMLElement>()
  let preserveInput = false
  let opener: HTMLElement | undefined
  let dismissed = false
  /** Focus stays where it is while the surface is open. */
  const keepsFocus = () => preserveInput || !!options.keepFocus?.()
  const target = computed(() => unrefElement(options.trigger) as HTMLElement | undefined)
  const dismiss = usePointerDismiss(open, target)

  // Where focus was when a pointer opened the surface, in the card's content. A surface dismissed
  // without a choice gives focus back there, as a window's own menu does; a choice keeps what its
  // action did with focus. A touch header whose input is focused keeps the input and its IME.
  function pointerOpen(event: PointerEvent) {
    if (target.value?.getAttribute('aria-expanded') === 'true') {
      dismissed = true
      if (preserveInput) event.preventDefault()
      return
    }
    const active = document.activeElement as HTMLElement | null
    const inContent = active?.closest('.card-content') ? active : undefined
    opener = inContent
    preserveInput =
      event.pointerType === 'touch' &&
      !!options.mobile?.() &&
      !!inContent &&
      (inContent.isContentEditable || inContent.matches('input,textarea'))
    if (preserveInput) event.preventDefault()
  }
  useEventListener(target, 'pointerdown', pointerOpen)
  useEventListener(target, 'keydown', () => {
    preserveInput = false
  })

  const content = computed<Content>(() => ({
    ...options.content,
    ...dismiss,
    onEscapeKeyDown() {
      dismissed = true
    },
    onOpenAutoFocus(event: Event) {
      const menu = elementOf(event.target)
      if (menu && 'focus' in menu) {
        menuElement.value = menu as HTMLElement
        if (opener) rememberOrigins(menu, [opener])
      }
      if (keepsFocus()) event.preventDefault()
    },
    onCloseAutoFocus(event: Event) {
      menuElement.value = undefined
      dismiss.onCloseAutoFocus(event)
      // A surface that gives way to another one opened by the same press never takes focus back
      // with it: the closing menu's exit runs after the new one took focus, and stealing it back
      // would read as a focus-outside and close the new menu.
      if (keepsFocus() || cardMenuOpen.value) event.preventDefault()
      else if (dismissed && opener?.isConnected && !event.defaultPrevented) {
        event.preventDefault()
        opener.focus({ preventScroll: true })
      }
      opener = undefined
      dismissed = false
    },
  }))

  // Keep pointer selection on native menu items from blurring the mobile editor.
  useEventListener(menuElement, 'pointerdown', (event) => {
    if (preserveInput) event.preventDefault()
  })
  useEventListener(menuElement, 'pointermove', (event) => {
    if ((event as PointerEvent).pointerType === 'mouse') preserveInput = false
  })
  useEventListener(menuElement, 'keydown', () => {
    preserveInput = false
  })
  useEventListener(
    computed(() => (open.value ? document : undefined)),
    'keydown',
    (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !keepsFocus()) return
      // What has focus still owns IME composition; ordinary Escape dismisses only this surface.
      event.stopPropagation()
      if (event.isComposing || event.keyCode === 229) return
      event.preventDefault()
      open.value = false
    },
    { capture: true },
  )

  // A checked item's icon is the menu's widest trailing content: keeping its room in every item
  // means a menu never changes width when its checkbox is ticked.
  const ui = computed<Ui | undefined>(() =>
    menuUiFor(typeof options.ui === 'function' ? options.ui() : options.ui, options.items?.()),
  )

  // Everything the dropdown or popover of this surface binds, in one place; a call site spreads it
  // (`v-bind="surface"`) and cannot forget a setting. The trigger still reads `open` itself, to say
  // that what it opens is open.
  const surface = computed(() =>
    cardSurfaceProps(
      open.value,
      (value: boolean) => {
        open.value = value
      },
      content.value,
      ui.value,
    ),
  )

  return { open, surface }
}
