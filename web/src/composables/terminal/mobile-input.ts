import { watchEffect } from 'vue'
import { t } from '../../plugins/i18n.ts'
import { inputMethodKey } from '../../utils/terminal/terminal-input.ts'

interface MobileInputOptions {
  active(): boolean
  input(text: string): void
  paste(text: string): void
  files(files: File[]): void
  /** `sent` when the host took the key, which then goes no further. */
  key(event: KeyboardEvent): 'sent' | 'native' | undefined
  special(key: string): void
  composing(): void
  /** The text an input method is composing, to show at the cursor; '' when it ends. */
  preedit(text: string): void
  focus(): void
  blur(): void
}

const specialKeys: Record<string, string> = {
  insertParagraph: 'Enter',
  insertLineBreak: 'Enter',
  deleteContentBackward: 'Backspace',
  deleteContentForward: 'Delete',
}

interface MobileListeners {
  key(event: KeyboardEvent): void
  beforeInput(event: InputEvent): void
  input(event: Event): void
  start(): void
  update(event: CompositionEvent): void
  end(): void
  paste(event: ClipboardEvent): void
  focus(): void
  blur(): void
}
function listenMobile(
  element: HTMLElement,
  listeners: MobileListeners,
  listening: AbortController,
) {
  const { signal } = listening
  element.addEventListener('keydown', listeners.key, { signal })
  element.addEventListener('keypress', listeners.key, { signal })
  element.addEventListener('keyup', listeners.key, { signal })
  element.addEventListener('beforeinput', listeners.beforeInput, { signal })
  element.addEventListener('input', listeners.input, { signal })
  element.addEventListener('compositionstart', listeners.start, { signal })
  element.addEventListener('compositionupdate', listeners.update, { signal })
  element.addEventListener('compositionend', listeners.end, { signal })
  element.addEventListener('paste', listeners.paste, { signal })
  element.addEventListener('focus', listeners.focus, { signal })
  element.addEventListener('blur', listeners.blur, { signal })
}
function mobileElement() {
  const element = document.createElement('div')
  element.className = 'terminal-mobile-input'
  element.setAttribute('role', 'textbox')
  const stopLabel = watchEffect(() =>
    element.setAttribute('aria-label', t('terminal.keyboard.input')),
  )
  element.setAttribute('aria-multiline', 'true')
  element.setAttribute('autocapitalize', 'off')
  element.setAttribute('autocorrect', 'off')
  element.spellcheck = false
  element.tabIndex = 0
  Object.assign(element.style, {
    position: 'absolute',
    left: '0',
    top: '0',
    width: '1px',
    height: '20px',
    opacity: '0',
    overflow: 'hidden',
    whiteSpace: 'pre',
    fontSize: '16px',
    lineHeight: '20px',
    pointerEvents: 'none',
  })
  return { element, stopLabel }
}

/** Android advertises image insertion only for a richly editable input. */
export function bindMobileInput(parent: HTMLElement, options: MobileInputOptions) {
  const { element, stopLabel } = mobileElement()
  let editable = false
  let composing = false
  let previewing = false
  let commitTimer: ReturnType<typeof setTimeout> | undefined
  let finishTimer: ReturnType<typeof setTimeout> | undefined
  let finishResolve: (() => void) | undefined
  const finish = () => {
    clearTimeout(finishTimer)
    finishTimer = undefined
    const resolve = finishResolve
    finishResolve = undefined
    resolve?.()
  }
  const placeCaret = () => {
    if (editable && document.activeElement === element && element.firstChild) {
      document
        .getSelection()
        ?.collapse(element.firstChild, element.firstChild.textContent?.length || 0)
    }
  }
  // A preceding character lets Android's deleteSurroundingText emit Backspace
  // even after the previous input has already been sent to the terminal.
  const clear = () => {
    element.textContent = '\u200b'
    placeCaret()
  }
  function commit() {
    clearTimeout(commitTimer)
    commitTimer = undefined
    const text = (element.textContent || '').replace(/^\u200b/, '')
    clear()
    if (text && editable && options.active()) options.input(text)
  }
  function setEditable(value: boolean) {
    // Focus restoration and ordinary terminal taps must not rewrite the IME's
    // editing state or selection while a composition is in progress.
    if (editable === value && element.contentEditable === String(value)) return
    editable = value
    // plaintext-only would make Chromium reject Gboard image commits again.
    element.contentEditable = String(value)
    element.setAttribute('aria-readonly', String(!value))
    element.inputMode = value ? 'text' : 'none'
    if (!value) {
      clearTimeout(commitTimer)
      commitTimer = undefined
      if (previewing) options.preedit('')
      previewing = false
      composing = false
      clear()
    } else placeCaret()
  }
  const key = (event: KeyboardEvent) => {
    if (!options.active()) {
      event.preventDefault()
      return
    }
    // Candidate confirmation/navigation belongs to the IME even on keyboards
    // that omit KeyboardEvent.isComposing on their final Enter key.
    if (composing) return
    if (event.type === 'keydown' && commitTimer !== undefined && !inputMethodKey(event)) commit()
    if (options.key(event) !== 'sent') return
    event.preventDefault()
    event.stopPropagation()
  }
  const beforeInput = (event: InputEvent) => {
    if (!editable || !options.active()) {
      event.preventDefault()
      return
    }
    if (composing || event.isComposing || event.inputType === 'insertCompositionText') return
    const files = [...(event.dataTransfer?.files || [])]
    if (files.length) {
      event.preventDefault()
      options.files(files)
      return
    }
    if (event.inputType === 'insertFromPaste') {
      event.preventDefault()
      options.paste(event.dataTransfer?.getData('text/plain') || event.data || '')
      return
    }
    const special = specialKeys[event.inputType]
    if (special) {
      event.preventDefault()
      if (commitTimer !== undefined) commit()
      options.special(special)
      clear()
    }
  }
  const input = (event: Event) => {
    if (!composing && !(event as InputEvent).isComposing && commitTimer === undefined) commit()
  }
  const start = () => {
    if (commitTimer !== undefined) commit()
    composing = true
    options.composing()
  }
  const update = (event: CompositionEvent) => {
    previewing = true
    options.preedit(event.data)
  }
  const end = () => {
    composing = false
    if (previewing) options.preedit('')
    previewing = false
    // Chromium can deliver the final DOM edit after compositionend. Read that
    // edit once instead of forwarding both the composition and input events.
    clearTimeout(commitTimer)
    commitTimer = setTimeout(commit, 0)
    if (finishResolve) {
      clearTimeout(finishTimer)
      finishTimer = setTimeout(finish, 0)
    }
  }
  const paste = (event: ClipboardEvent) => {
    // File paste is captured by the existing host upload handler before this.
    event.preventDefault()
    event.stopPropagation()
    if (options.active()) options.paste(event.clipboardData?.getData('text/plain') || '')
  }
  const focus = () => {
    if (!composing && commitTimer === undefined) clear()
    options.focus()
  }
  const listening = new AbortController()
  listenMobile(
    element,
    { key, beforeInput, input, start, update, end, paste, focus, blur: options.blur },
    listening,
  )
  setEditable(false)
  parent.append(element)
  return {
    element,
    setEditable,
    finishEditing() {
      finish()
      return new Promise<void>((resolve) => {
        finishResolve = resolve
        // Native blur normally ends composition synchronously. If a browser
        // omits compositionend, stop waiting without forwarding partial preedit.
        finishTimer = setTimeout(
          () => {
            if (!composing && commitTimer !== undefined) commit()
            finish()
          },
          composing ? 120 : 0,
        )
      })
    },
    dispose() {
      stopLabel()
      finish()
      clearTimeout(commitTimer)
      if (previewing) options.preedit('')
      listening.abort()
      element.remove()
    },
  }
}
