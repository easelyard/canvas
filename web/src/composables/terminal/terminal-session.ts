import type { CellMirror } from '../../../../shared/cell-wire.ts'
import type { CompletionToken } from '../../../../shared/completion.ts'
import type { WindowMetadata } from '../../../../shared/window-metadata.ts'
import type { ClipboardNotice, TerminalClipboard } from '../clipboard.ts'
import { emptyModifiers, type TerminalModifiers } from '../../utils/terminal/terminal-input.ts'
import type { TerminalGrid } from '../../utils/terminal/terminal-geometry.ts'
import type { TerminalInputHold } from '../../utils/terminal/terminal-input-hold.ts'
import type { TerminalReconnect } from '../../utils/terminal/terminal-reconnect.ts'
import type { bindTerminalTouch } from '../../utils/terminal/terminal-touch.ts'
import type { TerminalView } from '../../utils/terminal/terminal-view.ts'
import type { TerminalUploads, TerminalUploadState } from '../../utils/terminal/uploads.ts'
import { windowAutomation } from './window-automation.ts'
import type { CellPainter } from './cell-painter.ts'
import type { bindDesktopInput } from './desktop-input.ts'
import type { bindMobileInput } from './mobile-input.ts'
import type { bindMobileKeyboard, MobileKeyboardMode } from './mobile-keyboard.ts'
import type { TerminalConnection } from '../../utils/terminal/terminal-channels.ts'
import type { LogId } from '../../../../shared/log-line.ts'
import { log, logging } from '../../utils/log.ts'
import type { bindTerminalKeyboardLock } from './terminal-keyboard-lock.ts'
import type { bindTerminalMouse } from './terminal-mouse.ts'
import type { TerminalSelection } from './terminal-selection.ts'
import type { TerminalSettings } from './terminal-settings.ts'
import type { bindTerminalTouchpad } from './terminal-touchpad.ts'

/** What a card shows of its terminal. */
export type TerminalStatus = {
  layoutRestoring?: boolean
  status: 'connecting' | 'connected' | 'disconnected' | 'closed'
  screenReady?: boolean
  transitioning?: boolean
  error?: string
  readOnly?: boolean
  focusedPaneId?: string
  presentation?: { maximized: boolean; owned: boolean; token?: string; lease?: number }
  presentationCancelling?: boolean
  focusResize?: { owned: boolean }
  upload?: TerminalUploadState
  draggingFile?: boolean
  fileReading?: boolean
  clipboardError?: ClipboardNotice
  modifiers: TerminalModifiers
  keyboardRequested: boolean
  keyboardMode: MobileKeyboardMode
  /** The built-in keys are on screen. */
  keyboardDeck: boolean
  /** The composer's editor has the keyboard. */
  keyboardComposer: boolean
  /** A composer's text is on its way to the window, and why the last one did not arrive. */
  composerSending: boolean
  composerError?: string
  retryAttempt?: number
  /** The link may be stuck: the card says so and takes no input until it is clear. */
  linkDoubt?: boolean
}
export const initialStatus = (): TerminalStatus => ({
  status: 'connecting',
  modifiers: emptyModifiers(),
  keyboardRequested: false,
  keyboardMode: 'system',
  keyboardDeck: false,
  keyboardComposer: false,
  composerSending: false,
})
/** The layout and the focused pane's readable turn. */
export interface CompletionFrame {
  generation: number
  layout?: string
  focusedPaneId?: string
  completion?: CompletionToken
}

/**
 * One window in this browser. It outlives the cards that show it: a card mounts it into its
 * host, and a maximize or a canvas switch moves it to another host with its screen intact.
 */
export interface Session {
  target: { runtimeId: string; terminalId: string }
  /** The window's name in the diagnostic log. */
  logId: LogId
  state: TerminalStatus
  listeners: Set<(state: TerminalStatus) => void>
  /** Runs after every state change. */
  changed(): void
  settings: TerminalSettings

  /** The window's screen, the painter that shows it and the box that scales it into the host. */
  mirror: CellMirror
  painter: CellPainter
  surface: HTMLDivElement
  /** The font size in CSS pixels: the default, or a maximized view's zoom. */
  fontSize: number
  /** The revision on screen; -1 before this connection's first paint. */
  shown: number
  /** The grid on screen, with its size in the surface's own pixels. */
  painted?: TerminalGrid & { width: number; height: number }
  /** Work that waits until the screen shows the revision it arrived with. */
  awaitingPaint: { revision: number; run(): void }[]
  /** Content that was hidden stays covered until a fresh FRAME is on screen. */
  resuming: boolean

  host?: HTMLElement
  /** The host's content box from its ResizeObserver; reading it never forces layout. */
  available?: { width: number; height: number }
  viewVisible?: boolean
  /** The host intersects the viewport. */
  onScreen?: boolean
  reportedVisible?: boolean
  reportedFocused?: boolean
  magnified: boolean
  mobile: boolean
  editing?: boolean
  appShowing?: boolean
  resizing?: boolean
  /** The grid the window has in a card of its size. */
  cardGrid?: TerminalGrid
  focusResize?: { token: string; suspended: boolean; requested?: TerminalGrid }
  /**
   * The lease the server passed to this connection from the view's last one, while the view has
   * not asked under a token of its own, which renames it. Restoring the view ends it.
   */
  handedLease?: string
  cancelPresentation?: () => void
  presentationRevision: number

  connection?: TerminalConnection
  /** This page's view of the window, over all of its connections. */
  view: TerminalView
  reconnect: TerminalReconnect
  connectionRevision: number
  connectionError?: string
  metadata?: WindowMetadata
  lastName?: string

  readGeneration: number
  readGesture?: boolean
  completion?: CompletionFrame

  desktopInput?: ReturnType<typeof bindDesktopInput>
  mobileInput?: ReturnType<typeof bindMobileInput>
  keyboard?: ReturnType<typeof bindMobileKeyboard>
  keyboardLock?: ReturnType<typeof bindTerminalKeyboardLock>
  /** The key a shortcut was sent for, with the on-screen modifiers it used, while it repeats. */
  nativeKey?: { id: string; virtual: TerminalModifiers }
  // Browsers without a paste event for Ctrl+Shift+V fall back to the async clipboard.
  shiftPaste?: ReturnType<typeof setTimeout>
  /** Keystrokes typed while a composer send is in flight follow its paste. */
  input: TerminalInputHold
  mouse: ReturnType<typeof bindTerminalMouse>
  selection: TerminalSelection
  clipboard: TerminalClipboard
  touchpad: ReturnType<typeof bindTerminalTouchpad>
  touch: ReturnType<typeof bindTerminalTouch>
  /** Release the current host before another card adopts this session. */
  releaseHost?: () => void

  uploads: TerminalUploads
  /** The dialog asking how to paste rich content into this connection. */
  pasteChoice?: AbortController
  fileRead?: AbortController
  fileLink?: Promise<void>
  selectionRevision: number
  uploadUnverified?: boolean
  pickerPing?: { id: string; timer: ReturnType<typeof setTimeout> }
}

export const sessions = new Map<string, Session>()
/** Names of terminals that closed, for cards that still show them. */
const closedViews = new Map<string, { runtimeId: string; name?: string }>()
export function cachedTerminalView(terminalId: string) {
  const session = sessions.get(terminalId)
  if (session) return { name: session.lastName }
  const closed = closedViews.get(terminalId)
  return closed ? { name: closed.name } : undefined
}
export function rememberClosedView(session: Session) {
  closedViews.set(session.target.terminalId, {
    runtimeId: session.target.runtimeId,
    name: session.lastName,
  })
}
/** The connections changed: names of closed terminals on removed or changed ones are forgotten. */
export function forgetClosedViews(runtimeIds: ReadonlySet<string>, changed: readonly string[]) {
  for (const [id, view] of closedViews)
    if (!runtimeIds.has(view.runtimeId) || changed.includes(view.runtimeId)) closedViews.delete(id)
}
export function clearClosedViews() {
  closedViews.clear()
}
/** Ends a session for good: its devices, transfers and connection. */
export function disposeSession(session: Session) {
  session.fileRead?.abort()
  session.uploads.clear()
  session.releaseHost?.()
  session.host = undefined
  session.touch.dispose()
  session.touchpad.dispose()
  session.mouse.dispose()
  session.keyboard?.dispose()
  session.mobileInput?.dispose()
  session.desktopInput?.dispose()
  session.reconnect.pause()
  session.clipboard.dispose()
  session.painter.dispose()
  session.surface.remove()
}
export function contentFocusable(session: Session) {
  return !session.editing && !session.appShowing && (!session.mobile || session.magnified)
}
export function interactive(session: Session) {
  return contentFocusable(session) && !session.resuming
}
/** Connected, with a link that can carry a message now. */
export function online(session: Session) {
  return session.state.status === 'connected' && !!session.connection?.open
}
/** Another browser's maximized view has the window. */
export function maximizedElsewhere(session: Session) {
  return !!session.state.presentation?.maximized && !session.state.presentation.owned
}
/** The window is maximized and this view is not the one showing it so. */
export function paused(session: Session) {
  return (
    !!session.state.presentation?.maximized &&
    !(session.state.presentation.owned && session.magnified)
  )
}
/** The input this view's keyboard goes through. */
export function inputElement(session: Session) {
  return (session.mobileInput ?? session.desktopInput)?.element
}
/** A host shows the window, and the window that host is in is shown. */
export function isShown(session: Session) {
  return !!session.host?.isConnected && !session.surface.ownerDocument.hidden
}
/** Some window shows a terminal. */
export function anyShown() {
  for (const session of sessions.values()) if (isShown(session)) return true
  return false
}
/** This view's input has the keyboard. */
export function inputActive(session: Session) {
  const input = inputElement(session)
  return !!input && input === input.ownerDocument.activeElement
}

/** The part of a status the diagnostic log follows. */
const logged = (state: TerminalStatus) => ({
  status: state.status,
  retry: state.retryAttempt,
  ready: state.screenReady,
  readOnly: state.readOnly,
  doubt: state.linkDoubt,
  maximized: state.presentation?.maximized,
  owned: state.presentation?.owned,
  sizeOwned: state.focusResize?.owned,
  resuming: state.layoutRestoring,
})
export function setState(session: Session, patch: Partial<TerminalStatus>) {
  const previous = session.state
  const next = { ...previous, ...patch }
  if (
    next.status !== 'connected' ||
    next.readOnly ||
    (next.presentation?.maximized && !next.presentation.owned)
  )
    session.touchpad.cancel()
  session.state = next
  if (logging()) {
    const told = logged(previous),
      tells = logged(next)
    if (JSON.stringify(told) !== JSON.stringify(tells)) log('state', { w: session.logId, ...tells })
  }
  if (next.readOnly && session.shiftPaste !== undefined) {
    clearTimeout(session.shiftPaste)
    session.shiftPaste = undefined
  }
  session.desktopInput?.refresh()
  session.keyboardLock?.refresh()
  session.touchpad.refresh()
  // A listener may change the state again: those after it hear only of the last change.
  session.listeners.forEach((listener) => listener(session.state))
  session.changed()
}
export function setModifiers(session: Session, modifiers: Partial<TerminalModifiers> = {}) {
  setState(session, { modifiers: { ...emptyModifiers(), ...modifiers } })
}
/** A browser can claim input from another browser, but only an explicit release ends a takeover. */
export function takenOver(session: Session) {
  return !!windowAutomation(session.target.terminalId)?.takeover
}
/** Take input control of the window for this browser. */
export function claimFocus(session: Session) {
  if (
    !interactive(session) ||
    !online(session) ||
    maximizedElsewhere(session) ||
    takenOver(session)
  )
    return
  session.connection!.send({ type: 'focus' })
  setState(session, { readOnly: false })
}
/** Runs once the screen shows everything received so far: at once when it already does. */
export function afterPaint(session: Session, run: () => void) {
  if (session.shown === session.mirror.revision) run()
  else session.awaitingPaint.push({ revision: session.mirror.revision, run })
}

/**
 * The screen this browser shows of a window, while what it shows is the screen it last
 * received: a read of it then describes exactly what the user sees.
 */
export function shownScreen(target: { terminalId: string }) {
  const session = sessions.get(target.terminalId)
  if (
    !session ||
    session.mirror.revision < 0 ||
    session.shown !== session.mirror.revision ||
    session.appShowing ||
    session.resuming
  )
    return
  return { mirror: session.mirror, layout: session.completion?.layout }
}
