import { computed, shallowReactive, shallowRef, watch, type Ref } from 'vue'
import { useDocumentFocus } from '../document-focus.ts'

// A card is active or not, nothing in between: active while focus is anywhere in it, as a window
// is while anything in it holds focus: its content, its header, a panel it opened or a popup drawn
// outside it (useCardActive).
//
// Focus reaches a card in one of two ways, both ending in the one thing each card says for itself:
// how its content takes focus. A press on a card makes it active at once, wherever on the card it
// lands; the browser's own rule, which would focus the card's canvas frame or a header button, only
// applies to what the content and text fields focus themselves. Everything else that leads to a card
// (creating it, jumping or going to it, maximizing and restoring it) requests its focus, and the
// card takes it once it is there and ready.

export type CardKind = 'terminal' | 'note' | 'asset'
export interface CardRef {
  kind: CardKind
  id: string
}
/** The same card can be shown on the canvas, maximized over it or in picture-in-picture. */
export type CardSurface = 'canvas' | 'maximized' | 'pip'

/** A mounted card, as its shell (CanvasCard) offers it. */
export interface CardView extends CardRef {
  surface: CardSurface
  root: HTMLElement
  /** Whether its content can take focus now. */
  ready(): boolean
  /** Put focus in its content. */
  focus(): void
}

export interface CardFocusRequest {
  card: CardRef
  surface: CardSurface
  /** A control in the card, by selector, that takes focus instead of the content. */
  control?: string
  /** The pane a terminal must have focused before it takes the keyboard. */
  paneId?: string
}

/** An element of any window: events of a detached card come from another realm. */
export function elementOf(target: EventTarget | null): Element | undefined {
  return target && 'closest' in target ? (target as Element) : undefined
}

/** The root of the card an element belongs to; a card's canvas frame counts, resize edges included. */
export const cardRoot = (element: Element) =>
  element.closest<HTMLElement>('.canvas-card') ??
  element.closest('.vue-flow__node')?.querySelector<HTMLElement>('.canvas-card')

const focusable =
  'a[href],button,input,textarea,select,summary,[contenteditable="true"],audio,video,iframe,[tabindex]'
/** Whether the browser's own focus is the right one for a press there: a field, or the content. */
function focusesItself(target: Element) {
  const element = target.closest(focusable)
  return (
    !!element &&
    (element.matches('input,textarea,select,[contenteditable="true"]') ||
      !!element.closest('.card-content') ||
      // A control that acts without taking the keyboard leaves focus where it was.
      !!element.closest('[data-keep-focus]'))
  )
}
/** Whether focus is in the card's content, past a layer that waits for a first click. */
function contentFocused(root: HTMLElement) {
  const active = root.ownerDocument.activeElement
  return (
    !!active?.closest('.card-content') &&
    !active.closest('.card-content-activate') &&
    root.contains(active)
  )
}

export function useCardViews() {
  const views = shallowReactive(new Set<CardView>())
  /** The one request waiting for its card to mount or become ready. */
  const request = shallowRef<CardFocusRequest>()
  const claimant = computed(() => {
    const wanted = request.value
    return (
      wanted &&
      [...views].find(
        (view) =>
          view.kind === wanted.card.kind &&
          view.id === wanted.card.id &&
          view.surface === wanted.surface &&
          (wanted.control || view.ready()),
      )
    )
  })
  watch(
    claimant,
    (view) => {
      if (!view) return
      const { control } = request.value!
      request.value = undefined
      if (!control) return view.focus()
      const element = view.root.querySelector<HTMLElement>(control)
      const target = element?.matches(':disabled') ? element.closest('.vue-flow__node') : element
      if (target instanceof HTMLElement) target.focus({ preventScroll: true })
    },
    { flush: 'post' },
  )

  /** The card a press makes active, unless what was pressed takes focus itself. */
  function pressed({ target }: Event) {
    const element = elementOf(target)
    if (!element || focusesItself(element)) return
    const root = cardRoot(element)
    return root && [...views].find((item) => item.root === root)
  }
  /** Give a card focus now, or once its content is ready, unless the user goes elsewhere first. */
  function activate(view: CardView) {
    if (view.ready()) view.focus()
    else request.value = { card: view, surface: view.surface }
  }

  return {
    request,
    /** Offer a mounted card; returns what withdraws it. */
    register(view: CardView) {
      views.add(view)
      return () => views.delete(view)
    },
    press(event: PointerEvent) {
      if (event.button !== 0) return
      const view = pressed(event)
      if (view && !contentFocused(view.root)) activate(view)
    },
    /** The browser moves focus on mousedown: a press on a card has already decided where it is. */
    holdFocus(event: MouseEvent) {
      if (pressed(event)?.ready()) event.preventDefault()
    },
    /** Enter on a card's own frame makes it active, as a press does. */
    enter(event: KeyboardEvent) {
      const target = elementOf(event.target)
      if (event.key !== 'Enter' || !target?.matches('.vue-flow__node')) return
      const view = pressed(event)
      if (!view) return
      event.preventDefault()
      activate(view)
    },
  }
}

/**
 * Whether the card at `root` is active: focus stands in it, where a popup's focus stands at the
 * control that opened it (useDocumentFocus), while this page has focus. A frame in the card (a
 * captured app, a site) holds focus for this page: the page's window is blurred meanwhile.
 */
export function useCardActive(root: Readonly<Ref<HTMLElement | null | undefined>>) {
  const { focusedElement, contentFocused } = useDocumentFocus()
  return computed(
    () =>
      contentFocused.value &&
      !!focusedElement.value &&
      !!root.value?.contains(focusedElement.value),
  )
}
