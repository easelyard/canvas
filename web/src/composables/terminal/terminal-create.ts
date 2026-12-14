import { logWindow } from '../../../../shared/log-line.ts'
import { TerminalView } from '../../utils/terminal/terminal-view.ts'
import { CellMirror } from '../../../../shared/cell-wire.ts'
import { terminalTheme } from '../../../../shared/terminal-theme.ts'
import { isCurrentApi, uuid, type ApiContext } from '../../api/api.ts'
import { t } from '../../plugins/i18n.ts'
import { TerminalClipboard } from '../../utils/clipboard.ts'
import type { CellTheme } from '../../utils/terminal/cell-style.ts'
import { emptyModifiers } from '../../utils/terminal/terminal-input.ts'
import { TerminalInputHold } from '../../utils/terminal/terminal-input-hold.ts'
import { TerminalReconnect } from '../../utils/terminal/terminal-reconnect.ts'
import { bindTerminalTouch } from '../../utils/terminal/terminal-touch.ts'
import { TerminalUploads } from '../../utils/terminal/uploads.ts'
import { pendingWrites } from '../pending-writes.ts'
import { CellPainter } from './cell-painter.ts'
import { openTerminalLink } from './terminal-files.ts'
import { focusTerminal, operable, sendInput } from './terminal-keys.ts'
import { schedulePresentation, terminalFont, terminalTextSize } from './terminal-presentation.ts'
import { finishTerminalReadGesture, refreshReadFocus } from './terminal-read-focus.ts'
import {
  contentFocusable,
  inputElement,
  interactive,
  maximizedElsewhere,
  online,
  setState,
  type Session,
} from './terminal-session.ts'
import { TerminalSelection } from './terminal-selection.ts'
import type { TerminalSettings } from './terminal-settings.ts'
import { connect, connectionFailed, painted, refreshUploads } from './terminal-stream.ts'
import { bindTerminalMouse } from './terminal-mouse.ts'
import { bindTerminalTouchpad } from './terminal-touchpad.ts'

const theme: CellTheme = terminalTheme

/** Shift selects in this browser instead of reaching the program, except on a Mac. */
const selects = (event: MouseEvent) => event.shiftKey && !/Mac/.test(navigator.platform)

/** A session with its screen, pointer devices and transfers; a card mounts it and adds a keyboard. */
export function createSession(
  resource: Session['resource'],
  settings: TerminalSettings,
  context: ApiContext,
): Session {
  const mirror = new CellMirror()
  const surface = document.createElement('div')
  surface.className = 'terminal-surface'
  Object.assign(surface.style, { transformOrigin: 'top left', width: '100%', height: '100%' })
  const painter = new CellPainter(surface, mirror, {
    font: terminalFont(terminalTextSize),
    theme,
    onPaint: (revision) => painted(session, revision),
    onMetrics: () => schedulePresentation(session),
    // A selection gesture ending on a link selects; a tap of the virtual pointer never selects.
    onLink: (uri, event) => {
      if (
        session.host?.isConnected &&
        !session.state.transitioning &&
        (!event.isTrusted || !session.selection.active)
      )
        openTerminalLink(session, uri)
    },
  })
  const selection = new TerminalSelection(mirror, painter)
  /** May send pointer input: the user controls the window from this view. */
  const pointing = () =>
    operable(session) && !session.state.readOnly && !session.state.transitioning
  const cell = (x: number, y: number) => painter.cellAt(x, y)
  const send = (data: string) => sendInput(session, data)
  const rowHeight = () =>
    mirror.rows ? painter.element.getBoundingClientRect().height / mirror.rows : 0
  const touching = () => session.mobile && session.magnified && pointing()
  const copyGesture = () => session.clipboard.touchSelectionCompleted()
  const removeTouch = bindTerminalTouch(surface, {
    active: touching,
    mode: () => session.touchMode,
    focus: () => focusTerminal(session),
    copyGesture,
    cell,
    send,
    rowHeight,
  })
  // The touch handler releases its mouse input first.
  surface.addEventListener('touchend', finishTerminalReadGesture)
  surface.addEventListener('touchcancel', finishTerminalReadGesture)
  // Browser uploads and composer deliveries stop if the page closes.
  const transfer = `terminal-upload:${uuid()}`
  const session: Session = {
    resource: { ...resource },
    logId: logWindow({ runtimeId: resource.runtimeId, windowId: resource.windowId }),
    view: new TerminalView(uuid(), () => session.magnified),
    state: { status: 'connecting' },
    listeners: new Set(),
    changed: () => {
      refreshUploads(session)
      refreshReadFocus()
    },
    settings,
    mirror,
    painter,
    surface,
    fontSize: terminalTextSize,
    shown: -1,
    awaitingPaint: [],
    resuming: false,
    magnified: false,
    mobile: false,
    connectionRevision: 0,
    modifiers: emptyModifiers(),
    touchMode: 'scroll',
    keyboardRequested: false,
    input: new TerminalInputHold(),
    selection,
    removeTouch,
    mouse: bindTerminalMouse(surface, {
      active: pointing,
      cell,
      send,
      hover: () => session.settings.mouseHover,
      selection,
      selects,
      withholds: (event) => painter.withholds(event),
      rowHeight,
    }),
    touchpad: bindTerminalTouchpad(surface, painter.element, {
      active: touching,
      enabled: () => session.touchMode === 'touchpad',
      focus: () => focusTerminal(session),
      hover: () => session.settings.mouseHover,
      modifiers: () => session.modifiers,
      copyGesture,
      grid: () => mirror,
      send,
      selecting: () => selection.active,
      point: (at) => painter.setPointer(at),
      click: ({ column, row }) => {
        const uri = painter.linkAt(column, row)
        if (uri) openTerminalLink(session, uri)
      },
    }),
    clipboard: new TerminalClipboard(surface, {
      visible: () =>
        !!session.host?.isConnected &&
        !(
          session.state.presentation?.maximized &&
          (!session.state.presentation.owned || !session.magnified)
        ),
      controlsInput: () =>
        interactive(session) && session.state.status === 'connected' && !session.state.readOnly,
      focused: () => document.activeElement === inputElement(session),
      selection: () => selection.text,
      selects,
      programCopy: () => session.settings.programCopy,
      copyError: (clipboardError) => setState(session, { ...session.state, clipboardError }),
    }),
    reconnect: new TerminalReconnect({
      active: () => !!session.host?.isConnected && !document.hidden,
      connect: (probe) => void connect(session, probe),
      waiting: (attempt) =>
        setState(session, {
          ...session.state,
          status: 'connecting',
          error: undefined,
          retryAttempt: attempt || undefined,
        }),
      failed: () => {
        session.view.forgetInput()
        setState(session, {
          ...session.state,
          status: 'disconnected',
          error: session.connectionError,
          retryAttempt: undefined,
        })
      },
      timeout: () => connectionFailed(session, t('terminal.connection.timeout')),
    }),
    uploads: new TerminalUploads({
      readiness: () => {
        if (
          !isCurrentApi(context) ||
          !session.host?.isConnected ||
          !contentFocusable(session) ||
          session.state.status === 'closed' ||
          session.state.status === 'disconnected' ||
          (session.state.presentation?.maximized && !session.magnified)
        )
          return 'unavailable'
        if (
          document.hidden ||
          session.uploadUnverified ||
          session.resuming ||
          !session.state.screenReady ||
          !online(session) ||
          (session.magnified && (!session.state.focusResize?.owned || maximizedElsewhere(session)))
        )
          return 'waiting'
        return 'ready'
      },
      unavailableReason: () =>
        session.state.status === 'closed'
          ? t('terminal.closed')
          : maximizedElsewhere(session)
            ? t('terminal.maximized')
            : session.state.status === 'disconnected'
              ? t('terminal.upload.disconnected')
              : t('terminal.upload.targetChanged'),
      focus: () => focusTerminal(session),
      send: (message) => !!session.connection?.send(message),
      changed: (upload) => {
        setState(session, { ...session.state, upload })
        if (upload && ['waiting', 'preparing', 'uploading'].includes(upload.state))
          pendingWrites.start(transfer, 'upload')
        else pendingWrites.stop(transfer, 'upload')
      },
    }),
  }
  return session
}

/** Ends a session for good: its devices, transfers and connection. */
export function disposeSession(session: Session) {
  session.fileRead?.abort()
  session.uploads.clear()
  session.keyboardLock?.dispose()
  session.mouseDefaults?.dispose()
  session.removeTouch()
  session.touchpad.dispose()
  session.mouse.dispose()
  session.keyboard?.dispose()
  session.mobileInput?.dispose()
  session.desktopInput?.dispose()
  session.reconnect.pause()
  if (session.presentationFrame !== undefined) cancelAnimationFrame(session.presentationFrame)
  session.clipboard.dispose()
  session.painter.dispose()
}
