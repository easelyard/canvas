import { ref } from 'vue'
import { clipboardBorrowingFocus } from '../clipboard.ts'

export type MobileKeyboardMode = 'system' | 'builtin'
/** `deck` paints the built-in keys; `composer` means the composer editor owns native input. */
export interface MobileKeyboardState {
  open: boolean
  mode: MobileKeyboardMode
  deck: boolean
  composer: boolean
}
interface KeyboardOptions {
  active(): boolean
  changed(state: MobileKeyboardState): void
  setEditable(value: boolean): void
  finishEditing(): Promise<void>
}

const preferenceKey = 'canvas:mobile-keyboard-mode'
function preferredMode(): MobileKeyboardMode {
  try {
    return localStorage.getItem(preferenceKey) === 'builtin' ? 'builtin' : 'system'
  } catch {
    return 'system'
  }
}
function saveMode(mode: MobileKeyboardMode) {
  try {
    localStorage.setItem(preferenceKey, mode)
  } catch {
    /* Storage can be unavailable. */
  }
}

// Browser toolbars move the viewport by less than this; a docked IME by more.
const imeMinimum = 120
// Keyboards that change places wait this long at most for the page to resize.
const swapLimit = 400

/** A system IME is on screen: the viewport is well short of its height without one. */
export const systemKeyboardVisible = ref(false)
let owner: ReturnType<typeof bindMobileKeyboard> | undefined
let tallest = { width: 0, height: 0 }
let tallestView: Window | undefined
/** Any realm's editable element: a card's input can live in the picture-in-picture window. */
const editing = (element: EventTarget | null): element is HTMLElement =>
  !!element &&
  'matches' in element &&
  ((element as HTMLElement).isContentEditable ||
    (element as HTMLElement).matches('input, textarea'))
function viewportChanged(view: Window) {
  const visual = view.visualViewport
  const width = view.innerWidth,
    height = visual ? visual.height * visual.scale : view.innerHeight
  // A baseline belongs to the window it was measured in.
  if (view !== tallestView) {
    tallestView = view
    tallest = { width: 0, height: 0 }
  }
  // The IME can still occupy space after its editor loses focus.
  if (
    width !== tallest.width ||
    height > tallest.height ||
    (!systemKeyboardVisible.value && !editing(view.document.activeElement))
  )
    tallest = { width, height }
  const visible = tallest.height - height > imeMinimum
  if (visible === systemKeyboardVisible.value) return
  systemKeyboardVisible.value = visible
  owner?.imeChanged()
}
export function hideMobileKeyboard() {
  owner?.blur()
}
/**
 * A modal (a dialog, a file preview) takes the foreground: an open composer keeps its draft and
 * gets its editor back when the modal closes, as after a file picker; otherwise the keyboard closes.
 */
export function modalOverKeyboard(open: boolean) {
  owner?.modal(open)
}

/**
 * The keyboard of one terminal: the system IME or the built-in keys.
 *
 * The browser owns the IME. An editable input requests it, a read-only input takes
 * hardware keys under the built-in keys. A dismissed IME stays away until the next tap.
 */
export function bindMobileKeyboard(input: HTMLElement, options: KeyboardOptions) {
  let open = false,
    mode = preferredMode(),
    deck = false
  // A dialog or file picker has borrowed focus; the keyboard returns when it is done.
  let paused = false
  // A modal over the composer holds it, keeping the draft open, until the modal closes.
  let modalHeld = false
  // `opened` marks a composer that opened the keyboard itself and closes it again when it leaves.
  let composer: { element: HTMLElement; opened: boolean; lost?: () => void } | undefined
  let swap: ReturnType<typeof setTimeout> | undefined
  let resume: ReturnType<typeof setTimeout> | undefined
  let revision = 0
  let published: string | undefined

  const state = (): MobileKeyboardState => ({ open, mode, deck, composer: !!composer })
  /** Keep the current keys until the IME changes visibility or the browser declines it. */
  function layout(expired = false) {
    const system = mode === 'system' || !!composer
    const wanted = open && !system
    if (open && wanted !== deck && system !== systemKeyboardVisible.value && !expired) {
      swap ??= setTimeout(() => layout(true), swapLimit)
    } else {
      clearTimeout(swap)
      swap = undefined
      deck = wanted
    }
    const next = state(),
      signature = JSON.stringify(next)
    if (signature === published) return
    published = signature
    options.changed(next)
  }
  /**
   * Put the terminal input in the state the keyboard calls for. With `hold` it keeps focus;
   * `reopen` asks again for an IME the user dismissed, which only a fresh focus does.
   */
  async function attach(hold: boolean, reopen = false) {
    const current = ++revision
    const focused = hold && !paused && !composer && options.active()
    watchPage()
    const typing = focused && open && mode === 'system'
    if (!typing) {
      const editing = input.isContentEditable
      if (editing || !focused) input.blur()
      // A composition can end after the blur; its text is sent before the input goes read-only.
      // An input that was not editable has none, and takes focus at once.
      if (editing) {
        await options.finishEditing()
        if (current !== revision) return
      }
    }
    options.setEditable(typing)
    if (!focused) return
    if (typing && reopen) input.blur()
    input.focus({ preventScroll: true })
  }
  function claim() {
    if (owner === controller) return
    owner?.blur()
    owner = controller
    viewportChanged(view ?? window)
  }
  function focusMoved(event: FocusEvent) {
    // Another editor took focus and the IME with it.
    if (
      open &&
      !paused &&
      !composer &&
      mode === 'system' &&
      event.target !== input &&
      editing(event.target) &&
      !clipboardBorrowingFocus()
    )
      controller.blur()
  }
  function visibilityChanged() {
    if (!input.ownerDocument.hidden && owner === controller && open) void attach(true)
  }
  /** The listeners follow the input: a terminal moves to the picture-in-picture window with its keyboard. */
  let page: Document | undefined
  let view: Window | undefined
  function resize() {
    if (owner ? owner === controller : view === window) viewportChanged(view!)
  }
  function watchPage() {
    const next = input.ownerDocument
    if (next === page) return
    page?.removeEventListener('focusin', focusMoved)
    page?.removeEventListener('visibilitychange', visibilityChanged)
    view?.removeEventListener('resize', resize)
    view?.visualViewport?.removeEventListener('resize', resize)
    page = next
    view = next.defaultView ?? window
    page.addEventListener('focusin', focusMoved)
    page.addEventListener('visibilitychange', visibilityChanged)
    view.addEventListener('resize', resize)
    view.visualViewport?.addEventListener('resize', resize)
    if (!owner || owner === controller) viewportChanged(view)
  }
  const controller = {
    get state() {
      return state()
    },
    imeChanged() {
      if (swap) layout()
    },
    switchMode() {
      if (!options.active() || composer) return
      claim()
      if (!open) mode = preferredMode()
      mode = mode === 'system' ? 'builtin' : 'system'
      saveMode(mode)
      open = true
      void attach(true, true)
      layout()
    },
    /** Lend native input to the composer editor, or return the keyboard to the terminal. */
    composer(element?: HTMLElement, lost?: () => void) {
      if (!element) {
        if (!composer) return
        const editor = composer.element
        if (composer.opened) open = false
        composer = undefined
        const typing = open && mode === 'system'
        if (!typing && editor.ownerDocument.activeElement === editor) editor.blur()
        void attach(open, true)
        layout()
        return
      }
      if (!options.active()) return
      claim()
      composer = { element, lost, opened: composer ? composer.opened : !open }
      open = true
      void attach(false)
      element.focus({ preventScroll: true })
      layout()
    },
    /** A dialog over the terminal borrows focus, not the open keyboard. */
    suspend(value: boolean) {
      clearTimeout(resume)
      resume = undefined
      if (value) {
        paused = true
        void attach(false)
      } else if (paused)
        // The closing dialog releases its own focus first.
        resume = setTimeout(() => {
          resume = undefined
          paused = false
          void attach(true, true)
        }, 0)
    },
    /** A native file picker borrows the foreground; the result says whether the keyboard returns. */
    filePicker() {
      if (!open || owner !== controller) return
      paused = true
      return (restore: boolean) => {
        if (!paused) return
        paused = false
        if (!restore) controller.blur()
        else if (composer) composer.element.focus({ preventScroll: true })
        else void attach(true, true)
      }
    },
    /** Focus the terminal for hardware keys; `show` also opens its keyboard. */
    focus(show = false) {
      if (!options.active()) return
      claim()
      if (show && !open) {
        open = true
        layout()
      }
      void attach(true, !swap && !systemKeyboardVisible.value)
    },
    dismiss() {
      if (!paused) controller.blur()
    },
    modal(value: boolean) {
      if (!composer) {
        if (value) controller.dismiss()
        return
      }
      if (value) {
        if (paused) return
        paused = true
        modalHeld = true
      } else if (modalHeld) {
        modalHeld = false
        paused = false
        composer.element.focus({ preventScroll: true })
      }
    },
    /** Close the keyboard and the composer, whoever asked. */
    blur() {
      const lost = composer?.lost
      composer = undefined
      paused = false
      modalHeld = false
      open = false
      clearTimeout(resume)
      resume = undefined
      void attach(false)
      layout()
      lost?.()
    },
    dispose() {
      controller.blur()
      if (owner === controller) owner = undefined
      page?.removeEventListener('focusin', focusMoved)
      page?.removeEventListener('visibilitychange', visibilityChanged)
      view?.removeEventListener('resize', resize)
      view?.visualViewport?.removeEventListener('resize', resize)
      page = undefined
      view = undefined
    },
  }
  watchPage()
  return controller
}
