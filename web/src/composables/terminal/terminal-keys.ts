import { inputKind } from '../../../../shared/log-line.ts'
import { log, logging } from '../../utils/log.ts'
import { clipboardBorrowingFocus } from '../clipboard.ts'
import { encodeFocus, encodePaste } from '../../utils/terminal/terminal-encoder.ts'
import {
  hasModifiers,
  inputMethodKey,
  pressedKey,
  terminalShortcut,
  type TerminalModifiers,
} from '../../utils/terminal/terminal-input.ts'
import { terminalInputChunks } from '../../utils/terminal/terminal-input-chunks.ts'
import {
  claimFocus,
  contentFocusable,
  inputActive,
  inputElement,
  interactive,
  maximizedElsewhere,
  online,
  setModifiers,
  takenOver,
  type Session,
} from './terminal-session.ts'

// What the user types, pastes and focuses, on its way to the window.

/** This view may act on the window: it is live, shown and not behind another maximized view. */
export function operable(session: Session) {
  return (
    interactive(session) &&
    online(session) &&
    !maximizedElsewhere(session) &&
    // Keys typed into a link that may be stuck would land after a wait the user cannot see.
    !session.state.linkDoubt
  )
}
export function canWrite(session: Session) {
  return operable(session) && !session.state.readOnly && !takenOver(session)
}
/** A single key of a US keyboard; other text is an input method's and takes no modifiers. */
const typedCharacter = (data: string) => /^[\x20-\x7e]$/.test(data)

/**
 * Bytes for the window, from the browser that controls it. Input never claims control by itself,
 * so a view that only watches sends nothing. `typed` input ends a selection.
 */
export function sendInput(session: Session, data: string, typed = true) {
  const connection = session.connection
  const writable = () => session.connection === connection && canWrite(session)
  if (!data || !writable()) return
  if (typed) session.selection.clear()
  // One character typed while the touch modifiers are latched is that key pressed with them.
  if (session.mobile && typedCharacter(data) && hasModifiers(session.state.modifiers)) {
    data = pressedKey(data, session.state.modifiers)
    setModifiers(session)
  }
  if (logging())
    log('input', {
      w: session.logId,
      kind: inputKind(data),
      bytes: data.length,
      held: session.input.held,
    })
  session.input.write(() => {
    for (const chunk of terminalInputChunks(data)) {
      if (!writable()) return
      connection!.send({ type: 'input', data: chunk })
    }
  })
}
/** Input from a deliberate act on this view, which takes control of the window first. */
export function sendTerminalData(session: Session, data: string) {
  if (!data || !operable(session) || takenOver(session)) return false
  setModifiers(session)
  claimFocus(session)
  sendInput(session, data)
  return true
}
export function sendTerminalKey(
  session: Session,
  key: string,
  modifiers: Partial<TerminalModifiers>,
) {
  return sendTerminalData(session, pressedKey(key, modifiers))
}
export function pasteText(session: Session, text: string) {
  clearTimeout(session.shiftPaste)
  session.shiftPaste = undefined
  session.nativeKey = undefined
  sendTerminalData(session, encodePaste(text))
}

/** Give the terminal the focus; `keyboard` also opens its touch keyboard. */
export function focusTerminal(session: Session, keyboard = false) {
  if (!contentFocusable(session) || session.state.status === 'closed') return
  // A new focus claims control in inputFocused. Clicking an already focused input can reclaim it.
  if (inputActive(session)) claimFocus(session)
  if (session.keyboard) session.keyboard.focus(keyboard)
  else session.desktopInput?.element.focus({ preventScroll: true })
  session.keyboardLock?.refresh(true)
}
export function blurTerminal(session: Session) {
  if (session.keyboard) session.keyboard.blur()
  else session.desktopInput?.element.blur()
}
/** The terminal's input gained or lost the keyboard. */
export function inputFocused(session: Session, focused: boolean) {
  if (clipboardBorrowingFocus()) return
  if (!focused) {
    session.nativeKey = undefined
    setModifiers(session)
  } else claimFocus(session)
  sendInput(session, encodeFocus(focused), false)
}

const MODIFIER_KEYS = ['Alt', 'Control', 'Shift', 'Meta']

const shiftPasteChord = (event: KeyboardEvent) =>
  event.ctrlKey &&
  event.shiftKey &&
  !event.altKey &&
  !event.metaKey &&
  (event.code === 'KeyV' || event.key.toLowerCase() === 'v')

/** Pastes through the clipboard API once the terminal has not taken the Shift+Ctrl+V chord. */
function requestShiftPaste(session: Session) {
  const input = inputElement(session)
  clearTimeout(session.shiftPaste)
  const request = (session.shiftPaste = setTimeout(() => {
    if (!input || input.ownerDocument.activeElement !== input) return
    void input.ownerDocument.defaultView?.navigator.clipboard?.readText?.().then(
      (text) => {
        if (text && session.shiftPaste === request && input.ownerDocument.activeElement === input)
          pasteText(session, text)
      },
      () => {},
    )
  }, 150))
}

/** A clipboard chord the terminal handles, or the browser's Shift+paste left to the browser. */
function clipboardKey(session: Session, event: KeyboardEvent) {
  const chord = shiftPasteChord(event)
  if (chord && session.settings.shiftPaste === 'paste' && event.type === 'keydown' && !event.repeat)
    requestShiftPaste(session)
  if (chord && session.settings.shiftPaste === 'terminal') return
  const key = session.clipboard.key(event)
  if (key) session.nativeKey = undefined
  return key
}

/** A shortcut for the terminal, with the modifiers a virtual latch holds on auto-repeat. */
function sendShortcut(session: Session, event: KeyboardEvent, id: string) {
  // A virtual latch is consumed once, but remains held for auto-repeat.
  // Physical modifiers are read afresh on every repeated keydown.
  const virtual =
    session.mobile && event.repeat && session.nativeKey?.id === id
      ? session.nativeKey.virtual
      : session.state.modifiers
  session.nativeKey = undefined
  const data = terminalShortcut(event, virtual, navigator.platform)
  if (data && sendTerminalData(session, data)) {
    session.nativeKey = { id, virtual }
    return true
  }
  return false
}

/** A key into the mobile input element, which the browser's own input does not carry. */
function mobileKey(session: Session, event: KeyboardEvent) {
  const element = session.mobileInput?.element
  return !!(
    element &&
    inputActive(session) &&
    event.type === 'keydown' &&
    (event.key.length !== 1 ||
      (!element.isContentEditable && !event.ctrlKey && !event.altKey && !event.metaKey)) &&
    sendTerminalKey(session, event.key, {
      shift: event.key.length !== 1 && event.shiftKey,
      ctrl: event.ctrlKey,
      alt: event.altKey,
      meta: event.metaKey,
    })
  )
}

/**
 * A key before it is encoded as text: `sent` when the terminal took it, `native` when the browser
 * must keep it (a paste, an input method), otherwise the caller's.
 */
export function handleKey(session: Session, event: KeyboardEvent): 'sent' | 'native' | undefined {
  // Holding a modifier for a pointer gesture must not reclaim a read-only terminal.
  if (!interactive(session) || MODIFIER_KEYS.includes(event.key)) return 'native'
  if (inputMethodKey(event)) {
    // The input method owns every key of a composition, including copy and paste chords
    // reported with real key codes by some Linux IME bridges. Modifiers stay latched for the
    // character this key may still bring.
    session.nativeKey = undefined
    return 'native'
  }
  if (takenOver(session)) return session.clipboard.key(event) ?? 'sent'
  const clipboard = clipboardKey(session, event)
  if (clipboard) return clipboard
  const id = event.code || event.key
  if (event.type === 'keyup' && session.nativeKey?.id === id) {
    session.nativeKey = undefined
    return 'sent'
  }
  if (event.type === 'keypress' && session.nativeKey) return 'sent'
  if (event.type === 'keydown' && sendShortcut(session, event, id)) return 'sent'
  if (mobileKey(session, event)) return 'sent'
  if (event.type === 'keydown' && session.state.readOnly) claimFocus(session)
}
