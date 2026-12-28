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
const editing = (element: EventTarget | null) =>
  element instanceof HTMLElement &&
  (element.isContentEditable || element.matches('input, textarea'))
function viewportChanged() {
  const visual = window.visualViewport
  const width = window.innerWidth,
    height = visual ? visual.height * visual.scale : window.innerHeight
  // The IME can still occupy space after its editor loses focus.
  if (
    width !== tallest.width ||
    height > tallest.height ||
    (!systemKeyboardVisible.value && !editing(document.activeElement))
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
export class MobileKeyboard {
  private open = false
  private mode = preferredMode()
  private deck = false
  // A dialog or file picker has borrowed focus; the keyboard returns when it is done.
  private paused = false
  // A modal over the composer holds it, keeping the draft open, until the modal closes.
  private modalHeld = false
  // `opened` marks a composer that opened the keyboard itself and closes it again when it leaves.
  private editor: { element: HTMLElement; opened: boolean; lost?: () => void } | undefined
  private swap: ReturnType<typeof setTimeout> | undefined
  private resume: ReturnType<typeof setTimeout> | undefined
  private revision = 0
  private published: string | undefined

  private readonly input: HTMLElement
  private readonly options: KeyboardOptions

  constructor(input: HTMLElement, options: KeyboardOptions) {
    this.input = input
    this.options = options
    document.addEventListener('focusin', this.focusMoved)
    document.addEventListener('visibilitychange', this.visibilityChanged)
    // One shared listener, however many terminals bind.
    window.addEventListener('resize', viewportChanged)
    window.visualViewport?.addEventListener('resize', viewportChanged)
    viewportChanged()
  }

  get state(): MobileKeyboardState {
    return { open: this.open, mode: this.mode, deck: this.deck, composer: !!this.editor }
  }

  /** Keep the current keys until the IME changes visibility or the browser declines it. */
  private layout(expired = false) {
    const system = this.mode === 'system' || !!this.editor
    const wanted = this.open && !system
    if (this.open && wanted !== this.deck && system !== systemKeyboardVisible.value && !expired) {
      this.swap ??= setTimeout(() => this.layout(true), swapLimit)
    } else {
      clearTimeout(this.swap)
      this.swap = undefined
      this.deck = wanted
    }
    const next = this.state,
      signature = JSON.stringify(next)
    if (signature === this.published) return
    this.published = signature
    this.options.changed(next)
  }

  /**
   * Put the terminal input in the state the keyboard calls for. With `hold` it keeps focus;
   * `reopen` asks again for an IME the user dismissed, which only a fresh focus does.
   */
  private async attach(hold: boolean, reopen = false) {
    const current = ++this.revision
    const focused = hold && !this.paused && !this.editor && this.options.active()
    const typing = focused && this.open && this.mode === 'system'
    if (!typing) {
      const editing = this.input.isContentEditable
      if (editing || !focused) this.input.blur()
      // A composition can end after the blur; its text is sent before the input goes read-only.
      // An input that was not editable has none, and takes focus at once.
      if (editing) {
        await this.options.finishEditing()
        if (current !== this.revision) return
      }
    }
    this.options.setEditable(typing)
    if (!focused) return
    if (typing && reopen) this.input.blur()
    this.input.focus({ preventScroll: true })
  }

  private focusMoved = (event: FocusEvent) => {
    // Another editor took focus and the IME with it.
    if (
      this.open &&
      !this.paused &&
      !this.editor &&
      this.mode === 'system' &&
      event.target !== this.input &&
      editing(event.target) &&
      !clipboardBorrowingFocus()
    )
      this.blur()
  }

  private visibilityChanged = () => {
    if (!document.hidden && owner === this && this.open) void this.attach(true)
  }

  imeChanged() {
    if (this.swap) this.layout()
  }

  switchMode() {
    if (!this.options.active() || this.editor) return
    claim(this)
    if (!this.open) this.mode = preferredMode()
    this.mode = this.mode === 'system' ? 'builtin' : 'system'
    saveMode(this.mode)
    this.open = true
    void this.attach(true, true)
    this.layout()
  }

  /** Lend native input to the composer editor, or return the keyboard to the terminal. */
  composer(element?: HTMLElement, lost?: () => void) {
    if (!element) {
      if (!this.editor) return
      const editor = this.editor.element
      if (this.editor.opened) this.open = false
      this.editor = undefined
      const typing = this.open && this.mode === 'system'
      if (!typing && document.activeElement === editor) editor.blur()
      void this.attach(this.open, true)
      this.layout()
      return
    }
    if (!this.options.active()) return
    claim(this)
    this.editor = { element, lost, opened: this.editor ? this.editor.opened : !this.open }
    this.open = true
    void this.attach(false)
    element.focus({ preventScroll: true })
    this.layout()
  }

  /** A dialog over the terminal borrows focus, not the open keyboard. */
  suspend(value: boolean) {
    clearTimeout(this.resume)
    this.resume = undefined
    if (value) {
      this.paused = true
      void this.attach(false)
    } else if (this.paused)
      // The closing dialog releases its own focus first.
      this.resume = setTimeout(() => {
        this.resume = undefined
        this.paused = false
        void this.attach(true, true)
      }, 0)
  }

  /** A native file picker borrows the foreground; the result says whether the keyboard returns. */
  filePicker() {
    if (!this.open || owner !== this) return
    this.paused = true
    return (restore: boolean) => {
      if (!this.paused) return
      this.paused = false
      if (!restore) this.blur()
      else if (this.editor) this.editor.element.focus({ preventScroll: true })
      else void this.attach(true, true)
    }
  }

  /** Focus the terminal for hardware keys; `show` also opens its keyboard. */
  focus(show = false) {
    if (!this.options.active()) return
    claim(this)
    if (show && !this.open) {
      this.open = true
      this.layout()
    }
    void this.attach(true, !this.swap && !systemKeyboardVisible.value)
  }

  dismiss() {
    if (!this.paused) this.blur()
  }

  modal(value: boolean) {
    if (!this.editor) {
      if (value) this.dismiss()
      return
    }
    if (value) {
      if (this.paused) return
      this.paused = true
      this.modalHeld = true
    } else if (this.modalHeld) {
      this.modalHeld = false
      this.paused = false
      this.editor.element.focus({ preventScroll: true })
    }
  }

  /** Close the keyboard and the composer, whoever asked. */
  blur() {
    const lost = this.editor?.lost
    this.editor = undefined
    this.paused = false
    this.modalHeld = false
    this.open = false
    clearTimeout(this.resume)
    this.resume = undefined
    void this.attach(false)
    this.layout()
    lost?.()
  }

  dispose() {
    this.blur()
    if (owner === this) owner = undefined
    document.removeEventListener('focusin', this.focusMoved)
    document.removeEventListener('visibilitychange', this.visibilityChanged)
  }
}

function claim(keyboard: MobileKeyboard) {
  if (owner === keyboard) return
  owner?.blur()
  owner = keyboard
}

export function bindMobileKeyboard(input: HTMLElement, options: KeyboardOptions) {
  return new MobileKeyboard(input, options)
}
