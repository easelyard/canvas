import { fileSteps } from '../../utils/terminal/uploads.ts'
import { bindDesktopInput } from './desktop-input.ts'
import { bindMobileInput } from './mobile-input.ts'
import { bindMobileKeyboard, type MobileKeyboardState } from './mobile-keyboard.ts'
import { handleKey, inputFocused, pasteText, sendInput, sendTerminalKey } from './terminal-keys.ts'
import {
  claimFocus,
  interactive,
  setModifiers,
  setState,
  takenOver,
  type Session,
} from './terminal-session.ts'

/**
 * The input the session types through: a plain field, or on touch the input with Canvas's own
 * keyboard. A picture-in-picture window has the plain field in either mode.
 */
export function bindKeyboard(session: Session) {
  const touch = session.mobile && session.surface.ownerDocument === document
  if (touch ? session.keyboard : session.desktopInput) return
  session.keyboard?.dispose()
  session.keyboard = undefined
  session.mobileInput?.dispose()
  session.mobileInput = undefined
  session.desktopInput?.dispose()
  session.desktopInput = undefined
  if (!touch) {
    session.desktopInput = bindDesktopInput(session.surface, {
      active: () =>
        interactive(session) &&
        session.state.status !== 'closed' &&
        !(session.state.presentation?.maximized && !session.state.presentation.owned),
      readOnly: () => takenOver(session),
      send: (data) => sendInput(session, data),
      key: (event) => handleKey(session, event),
      paste: (text) => pasteText(session, text),
      preedit: (text) => session.painter.setPreedit(text),
      focus: () => inputFocused(session, true),
      blur: () => inputFocused(session, false),
      mac: /Mac/.test(navigator.platform),
    })
    return
  }
  const input = (session.mobileInput = bindMobileInput(session.surface, {
    active: () => interactive(session) && !!session.host?.isConnected,
    input: (text) => {
      claimFocus(session)
      sendInput(session, text)
    },
    paste: (text) => pasteText(session, text),
    files: (files) => session.uploads.enqueue(fileSteps(files)),
    key: (event) => handleKey(session, event),
    special: (key) => void sendTerminalKey(session, key, session.state.modifiers),
    composing: () => {
      session.nativeKey = undefined
      setModifiers(session)
    },
    preedit: (text) => session.painter.setPreedit(text),
    focus: () => inputFocused(session, true),
    blur: () => inputFocused(session, false),
  }))
  const keyboardChanged = (state: MobileKeyboardState) => {
    setState(session, {
      keyboardRequested: state.open,
      keyboardMode: state.mode,
      keyboardDeck: state.deck,
      keyboardComposer: state.composer,
    })
  }
  session.keyboard = bindMobileKeyboard(input.element, {
    active: () => session.magnified && !!session.host?.isConnected && !takenOver(session),
    changed: keyboardChanged,
    setEditable: input.setEditable,
    finishEditing: input.finishEditing,
  })
  keyboardChanged(session.keyboard.state)
}
