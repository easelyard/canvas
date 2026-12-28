import { log } from '../../utils/log.ts'
import type { PaneAction, PaneContext } from '../../../../shared/pane-context.ts'
import { api, apiContext } from '../../api/api.ts'
import { transferError } from '../../api/transfer-error.ts'
import { t } from '../../plugins/i18n.ts'
import { encodeMouse } from '../../utils/terminal/terminal-encoder.ts'
import type { TerminalModifiers } from '../../utils/terminal/terminal-input.ts'
import { bindTerminalMouseDefaults } from '../../utils/terminal/terminal-mouse-defaults.ts'
import { readWindowText } from '../../utils/terminal/scan/window.ts'
import { sameTerminalGrid, type TerminalGrid } from '../../utils/terminal/terminal-geometry.ts'
import { bindFileInput } from '../../utils/terminal/file-input.ts'
import type { TouchpadControl } from '../../utils/terminal/touchpad-gesture.ts'
import { errorMessage } from '../notify.ts'
import { createSession } from './terminal-create.ts'
import { acceptsFile, receivePaste, windowPath } from './terminal-files.ts'
import { bindKeyboard } from './terminal-keyboard.ts'
import { bindTerminalKeyboardLock } from './terminal-keyboard-lock.ts'
import {
  blurTerminal,
  focusTerminal,
  canWrite,
  sendInput,
  sendTerminalKey,
} from './terminal-keys.ts'
import { liveTerminalMetadata } from './terminal-metadata.ts'
import {
  endFocusSize,
  present,
  schedulePresentation,
  setTerminalZoom,
  updateFocusSize,
} from './terminal-presentation.ts'
import { terminalSocketsShown } from './terminal-connection.ts'
import { refreshReadFocus, syncViewVisibility } from './terminal-read-focus.ts'
import {
  anyShown,
  claimFocus,
  contentFocusable,
  interactive,
  inputElement,
  online,
  sessions,
  setModifiers,
  shownScreen,
  setState,
  type Session,
  type TerminalStatus,
} from './terminal-session.ts'
import type { TerminalSettings } from './terminal-settings.ts'
import { disconnect, refreshUploads, setContentHidden, windowRemoved } from './terminal-stream.ts'

/** A composer send holds terminal input at most this long, so a stalled delivery never freezes typing. */
const COMPOSER_INPUT_HOLD_MS = 5000

/** What the card that shows a window asks of it. */
export interface CardView {
  /** The grid of the window's card (normalTerminalGrid). */
  cardGrid: TerminalGrid
  settings: TerminalSettings
  /** The canvas's layout is being edited, which hides the terminal. */
  editing: boolean
  /** A captured app covers the terminal. */
  appShowing: boolean
  closed: boolean
}
export type TerminalHandle = ReturnType<typeof mountTerminal>

function startSession(
  host: HTMLElement,
  target: Session['target'],
  flags: { magnified: boolean; mobile: boolean },
  view: CardView,
  listener: (state: TerminalStatus) => void,
) {
  const context = apiContext()
  const id = target.terminalId
  const session = sessions.get(id) ?? createSession(target, view.settings, context)
  sessions.set(id, session)
  // Vue may mount a replacement host before disposing the old component. Only
  // the current host owns its presentation and temporary size request.
  session.releaseHost?.()
  if (session.host !== host) {
    endFocusSize(session)
    session.available = undefined
  }
  session.host = host
  session.viewVisible = true
  session.onScreen = false
  session.mobile = flags.mobile
  session.magnified = flags.magnified
  session.resizing = false
  session.cardGrid = view.cardGrid
  session.settings = view.settings
  session.nativeKey = undefined
  if (!interactive(session)) blurTerminal(session)
  setModifiers(session)
  const page = host.ownerDocument
  const window = page.defaultView!
  const changedDocument = page !== session.surface.ownerDocument
  host.appendChild(session.surface)
  // A terminal shown again judges its socket again, even without a visibility change.
  if (anyShown()) terminalSocketsShown()
  if (changedDocument) session.painter.documentChanged()
  else session.painter.refreshMetrics()
  host.style.backgroundColor = session.painter.background
  setTerminalZoom(session, view.settings.maximizedZoom)
  // A frame fitted to the previous host stays covered until this host has been measured.
  present(session)
  bindKeyboard(session)
  /** This card shows the session and may act on the window for the user. */
  const usable = () => session.host === host && host.isConnected && acceptsFile(session)
  const mine = () => session.host === host
  // Native fullscreen and its keyboard lock belong to the workspace window.
  if (page === document)
    session.keyboardLock = bindTerminalKeyboardLock(
      inputElement(session)!,
      () => host.isConnected && canWrite(session),
    )
  session.listeners.add(listener)
  if (view.closed) windowRemoved(session)
  listener(session.state)
  if (!view.closed && !session.connection)
    session.reconnect.resume(liveTerminalMetadata.value.get(target.terminalId) !== null)
  else if (session.state.status === 'connected') session.reconnect.connected()
  return { session, context, usable, mine, window }
}

function bindRightClick(session: Session, usable: () => boolean) {
  return bindTerminalMouseDefaults(
    session.surface,
    usable,
    () => session.settings.rightClick,
    (event, action) => {
      if (!usable() || session.state.transitioning) return false
      if (action === 'down') focusTerminal(session)
      if (session.state.readOnly) return false
      sendInput(
        session,
        encodeMouse({
          type: action === 'down' ? 'press' : action === 'up' ? 'release' : 'move',
          button: 'right',
          ...session.painter.cellAt(event.clientX, event.clientY),
          shift: event.shiftKey,
          alt: event.altKey,
          ctrl: event.ctrlKey,
        }),
      )
      return true
    },
  )
}

function observeHost(session: Session, host: HTMLElement, window: Window) {
  const observer = new window.ResizeObserver((entries) => {
    const box = entries.at(-1)?.contentRect
    if (session.host !== host || !box) return
    session.available = { width: box.width, height: box.height }
    // Ask for the new grid now, so the old frame is covered before this size is painted.
    updateFocusSize(session)
    present(session)
    schedulePresentation(session)
    session.touchpad.refresh()
  })
  observer.observe(host)
  const intersection = new window.IntersectionObserver(
    (entries) => {
      const entry = entries.at(-1)
      if (session.host !== host || !entry) return
      session.viewVisible = entry.isIntersecting
      syncViewVisibility(session)
    },
    { rootMargin: '96px' },
  )
  intersection.observe(host)
  const onScreen = new window.IntersectionObserver((entries) => {
    const entry = entries.at(-1)
    if (session.host !== host || !entry) return
    session.onScreen = entry.isIntersecting
    refreshReadFocus()
  })
  onScreen.observe(host)
  return { observer, intersection, onScreen }
}

interface HostCleanup {
  mouseDefaults: ReturnType<typeof bindTerminalMouseDefaults>
  removeFileInput: () => void
  observer: ResizeObserver
  intersection: IntersectionObserver
  onScreen: IntersectionObserver
  listener: (state: TerminalStatus) => void
}

function releaseHostOf(session: Session, cleanup: HostCleanup) {
  return () => {
    session.releaseHost = undefined
    session.cancelPresentation?.()
    session.mouse.cancel()
    session.touchpad.cancel()
    session.touch.cancel()
    session.clipboard.reset()
    session.desktopInput?.cancel()
    session.painter.detach()
    cleanup.mouseDefaults.dispose()
    session.keyboardLock?.dispose()
    session.keyboardLock = undefined
    cleanup.removeFileInput()
    cleanup.observer.disconnect()
    cleanup.intersection.disconnect()
    cleanup.onScreen.disconnect()
    session.onScreen = false
    session.listeners.delete(cleanup.listener)
  }
}

async function paneContextAt(
  at: {
    session: Session
    host: HTMLElement
    usable: () => boolean
    target: Session['target']
    context: ReturnType<typeof apiContext>
  },
  x: number,
  y: number,
  signal: AbortSignal,
): Promise<PaneContext | null> {
  const { session, host, usable, target, context } = at
  // A screen still on its way to the page has no usable layout yet. A menu asked for in
  // that moment waits for it, for a second at most, instead of reporting nothing there.
  const settled = () =>
    !!session.completion?.layout &&
    !session.resizing &&
    !session.state.transitioning &&
    session.shown === session.mirror.revision
  for (let frames = 0; !settled() && frames < 60 && !signal.aborted; frames++)
    await new Promise((resolve) => host.ownerDocument.defaultView?.requestAnimationFrame(resolve))
  const layout = session.completion?.layout
  if (!usable() || !layout || !settled() || signal.aborted) return null
  const rect = session.painter.element.getBoundingClientRect()
  if (x < rect.left || y < rect.top || x >= rect.right || y >= rect.bottom) return null
  const point = {
    ...session.painter.cellAt(x, y),
    cols: session.mirror.cols,
    rows: session.mirror.rows,
    layout,
  }
  return (
    await api<{ pane: PaneContext | null }>(
      `${windowPath(target)}/pane-context`,
      { method: 'POST', body: JSON.stringify(point), signal },
      context,
    )
  ).pane
}

async function paneActionOn(
  session: Session,
  usable: () => boolean,
  target: Session['target'],
  context: ReturnType<typeof apiContext>,
  pane: PaneContext,
  command: PaneAction,
) {
  if (!usable()) throw new Error(t('terminal.unavailable'))
  try {
    await api(
      `${windowPath(target)}/pane-action`,
      {
        method: 'POST',
        body: JSON.stringify({ pane: { paneId: pane.paneId, bootId: pane.bootId }, command }),
      },
      context,
    )
  } catch (reason) {
    // A refusal the server names by its code is said in the reader's language.
    throw new Error(transferError(errorMessage(reason)))
  }
}

function prepareFilesFor(session: Session, host: HTMLElement) {
  const revision = session.selectionRevision
  const finishKeyboard = session.keyboard?.filePicker()
  let selected = false
  return {
    complete(files: File[]) {
      if (selected) return
      selected = true
      const valid = session.host === host && revision === session.selectionRevision
      finishKeyboard?.(valid)
      if (!valid || !files.length) return
      session.uploadUnverified = true
      session.uploads.enqueue(files)
      refreshUploads(session)
    },
    dispose() {
      selected = true
      finishKeyboard?.(false)
    },
  }
}

function cancelMaximizedOn(session: Session, mine: () => boolean) {
  const presentation = session.state.presentation
  if (
    !mine() ||
    !presentation?.maximized ||
    presentation.lease === undefined ||
    !presentation.token ||
    session.state.presentationCancelling ||
    !online(session)
  )
    return
  setState(session, { presentationCancelling: true })
  session.connection!.send({ type: 'presentation-cancel', lease: presentation.lease })
}

function sendComposerDraft(
  session: Session,
  holdInput: () => () => void,
  composer: string,
  version: number,
  offset: number,
  files: string[],
) {
  if (session.state.composerSending) return
  setState(session, { composerSending: true, composerError: undefined })
  const name =
    files.length === 1
      ? files[0]!
      : files.length
        ? t('terminal.upload.files', { count: files.length })
        : ''
  // Keystrokes typed while the send runs follow its paste. The hold starts only when the send
  // itself starts (not while it waits behind another upload) and never outlasts a few seconds.
  let release: (() => void) | undefined, limit: ReturnType<typeof setTimeout> | undefined
  const settle = () => {
    clearTimeout(limit)
    release?.()
    release = undefined
  }
  session.uploads.enqueueStored(
    { type: 'composer-send', composer, version, offset },
    {
      name,
      fileCount: files.length,
      started: () => {
        release = holdInput()
        limit = setTimeout(settle, COMPOSER_INPUT_HOLD_MS)
      },
      done: (error) => {
        settle()
        setState(session, { composerSending: false, composerError: error })
      },
    },
  )
}

function disposeMount(session: Session) {
  session.releaseHost?.()
  session.selectionRevision++
  session.uploads.invalidate(t('terminal.upload.targetChanged'))
  session.uploadUnverified = false
  session.pasteChoice?.abort()
  endFocusSize(session)
  session.keyboard?.blur()
  session.host = undefined
  // A cached terminal must never keep a dismissed window alive.
  if (session.surface.ownerDocument !== document) {
    document.adoptNode(session.surface)
    session.painter.documentChanged()
  }
  syncViewVisibility(session)

  session.magnified = false
  session.reconnect.pause()
  if (session.state.status !== 'connected') disconnect(session)
}

/**
 * Shows a window in a card's host and returns the card's handle on it. The session is created
 * on first use and adopted, screen and connection intact, by whichever card mounts it next.
 */
export function mountTerminal(
  host: HTMLElement,
  target: Session['target'],
  { magnified, mobile }: { magnified: boolean; mobile: boolean },
  view: CardView,
  listener: (state: TerminalStatus) => void,
) {
  const { session, context, usable, mine, window } = startSession(
    host,
    target,
    { magnified, mobile },
    view,
    listener,
  )
  const mouseDefaults = bindRightClick(session, usable)
  const removeFileInput = bindFileInput(
    host,
    session.uploads,
    (draggingFile) => {
      if (session.host === host) setState(session, { draggingFile })
    },
    (data) => receivePaste(session, data, usable),
  )
  const { observer, intersection, onScreen } = observeHost(session, host, window)
  session.releaseHost = releaseHostOf(session, {
    mouseDefaults,
    removeFileInput,
    observer,
    intersection,
    onScreen,
    listener,
  })
  syncViewVisibility(session)
  schedulePresentation(session)

  /** Holds keystrokes until the returned release; they then follow in order. */
  const holdInput = () => {
    log('hold', { w: session.logId, on: true })
    const release = session.input.hold()
    return () => {
      log('hold', { w: session.logId, on: false })
      release()
    }
  }
  return {
    update(view: CardView) {
      if (!mine()) return
      const touchChanged = view.settings.touchMode !== session.settings.touchMode
      // The touchpad releases what it holds while it is still in use.
      if (touchChanged) session.touchpad.cancel()
      session.settings = view.settings
      if (touchChanged) setModifiers(session)
      setTerminalZoom(session, view.settings.maximizedZoom)
      if (!sameTerminalGrid(session.cardGrid, view.cardGrid)) {
        session.cardGrid = view.cardGrid
        present(session)
      }
      setContentHidden(session, 'editing', view.editing)
      setContentHidden(session, 'appShowing', view.appShowing)
      if (view.closed && session.state.status !== 'closed') windowRemoved(session)
    },
    allowsContextMenu() {
      return mouseDefaults.allowsContextMenu()
    },
    /** The pane under a viewport point, once the screen that shows it has settled. */
    async paneContext(x: number, y: number, signal: AbortSignal): Promise<PaneContext | null> {
      return paneContextAt({ session, host, usable, target, context }, x, y, signal)
    },
    async paneAction(pane: PaneContext, command: PaneAction) {
      return paneActionOn(session, usable, target, context, pane, command)
    },
    focus(options: { keyboard?: boolean } = {}) {
      if (mine()) focusTerminal(session, options.keyboard)
    },
    blur() {
      session.touchpad.cancel()
      blurTerminal(session)
      setModifiers(session)
    },
    switchKeyboard() {
      if (!mine() || !contentFocusable(session)) return
      session.touchpad.cancel()
      setModifiers(session)
      claimFocus(session)
      session.keyboard?.switchMode()
    },
    suspendKeyboard(value: boolean) {
      if (!mine()) return
      if (value) session.touchpad.cancel()
      session.keyboard?.suspend(value)
    },
    /** The composer's file picker borrows foreground without ending the keyboard's open intent. */
    holdKeyboardForPicker() {
      return session.host === host ? session.keyboard?.filePicker() : undefined
    },
    /** The open composer editor owns native input; `lost` collapses it when the keyboard closes. */
    composerKeyboard(editor?: HTMLElement, lost?: () => void) {
      if (!mine()) return
      if (editor) {
        session.touchpad.cancel()
        setModifiers(session)
      }
      session.keyboard?.composer(editor, lost)
    },
    setModifiers(modifiers: Partial<TerminalModifiers>) {
      setModifiers(session, modifiers)
    },
    sendKey(key: string, modifiers: Partial<TerminalModifiers> = session.state.modifiers) {
      sendTerminalKey(session, key, modifiers)
    },
    prepareFiles() {
      if (mine()) return prepareFilesFor(session, host)
    },
    cancelMaximized() {
      cancelMaximizedOn(session, mine)
    },
    readText(signal: AbortSignal) {
      return readWindowText(windowPath(target), () => shownScreen(target), context, signal)
    },
    copyText(text: string) {
      return session.clipboard.copyText(text)
    },
    touchpadControl(action: TouchpadControl) {
      if (mine()) session.touchpad.control(action)
    },
    setResizing(value: boolean) {
      session.resizing = value
      present(session)
    },
    cancelUpload() {
      session.uploads.cancel()
    },
    holdInput,
    /** Deliver the stored draft version the user saw; Canvas streams its files to the native inbox. */
    sendComposer(composer: string, version: number, offset: number, files: string[]) {
      sendComposerDraft(session, holdInput, composer, version, offset, files)
    },
    /** The window is gone. */
    closed: () => session.state.status === 'closed',
    /** An edited draft leaves the failure of the last send behind. */
    composerEdited() {
      if (session.state.composerError) setState(session, { composerError: undefined })
    },
    reconnect() {
      disconnect(session)
      session.reconnect.restart()
    },
    dispose() {
      if (session.host === host) disposeMount(session)
    },
  }
}
