import { logIdentifier } from '../../../../shared/log-line.ts'
import { TerminalView } from '../../utils/terminal/terminal-view.ts'
import { CellMirror } from '../../../../shared/cell-wire.ts'
import { api, apiUpload, isCurrentApi, segment, uuid, type ApiContext } from '../../api/api.ts'
import { t } from '../../plugins/i18n.ts'
import { TerminalClipboard } from '../clipboard.ts'
import { TerminalInputHold } from '../../utils/terminal/terminal-input-hold.ts'
import {
  TerminalReconnect,
  terminalInputHasFocus,
} from '../../utils/terminal/terminal-reconnect.ts'
import { bindTerminalTouch } from '../../utils/terminal/terminal-touch.ts'
import { TerminalUploads } from '../../utils/terminal/uploads.ts'
import { pendingWrites } from '../pending-writes.ts'
import { CellPainter } from './cell-painter.ts'
import { openTerminalLink, windowPath } from './terminal-files.ts'
import { canWrite, focusTerminal, sendInput } from './terminal-keys.ts'
import {
  schedulePresentation,
  terminalFont,
  terminalTextSize,
  terminalTheme,
} from './terminal-presentation.ts'
import { finishTerminalReadGesture, refreshReadFocus } from './terminal-read-focus.ts'
import {
  initialStatus,
  inputActive,
  inputElement,
  maximizedElsewhere,
  online,
  setState,
  isShown,
  type Session,
} from './terminal-session.ts'
import { TerminalSelection } from './terminal-selection.ts'
import type { TerminalSettings } from './terminal-settings.ts'
import { connect, connectionFailed, painted, refreshUploads } from './terminal-stream.ts'
import { bindTerminalMouse } from './terminal-mouse.ts'
import { bindTerminalTouchpad } from './terminal-touchpad.ts'

/** Shift selects in this browser instead of reaching the program, except on a Mac. */
const selects = (event: MouseEvent) => event.shiftKey && !/Mac/.test(navigator.platform)

function uploadReadiness(
  session: Session,
  surface: HTMLElement,
  context: ApiContext,
): 'unavailable' | 'waiting' | 'ready' {
  if (
    !isCurrentApi(context) ||
    session.state.status === 'closed' ||
    maximizedElsewhere(session) ||
    (session.state.presentation?.maximized && !session.magnified)
  )
    return 'unavailable'
  // A card that left, a hidden page, a lost link: the queue waits, nothing is dropped.
  if (
    !session.host?.isConnected ||
    surface.ownerDocument.hidden ||
    session.resuming ||
    !session.state.screenReady ||
    !online(session) ||
    session.state.readOnly ||
    !navigator.onLine ||
    (session.magnified && (!session.state.focusResize?.owned || maximizedElsewhere(session)))
  )
    return 'waiting'
  return 'ready'
}

function uploadUnavailableReason(session: Session) {
  return session.state.status === 'closed'
    ? t('terminal.closed')
    : maximizedElsewhere(session) || session.state.presentation?.maximized
      ? t('terminal.maximized')
      : t('terminal.upload.targetChanged')
}

function clipboardVisible(session: Session) {
  return (
    !!session.host?.isConnected &&
    !(
      session.state.presentation?.maximized &&
      (!session.state.presentation.owned || !session.magnified)
    )
  )
}

/** The queue's three operations: one file into the inbox, one stored attachment, one paste. */
function terminalUploads(
  session: () => Session,
  surface: HTMLElement,
  context: ApiContext,
  transfer: string,
): TerminalUploads {
  return new TerminalUploads({
    readiness: () => uploadReadiness(session(), surface, context),
    unavailableReason: () => uploadUnavailableReason(session()),
    focus: () => focusTerminal(session()),
    uploadFile: async (file, signal, loaded) =>
      (
        await apiUpload<{ path: string }>(
          `${windowPath(session().target)}/inbox?name=${segment(file.name)}&size=${file.size}`,
          file,
          loaded,
          signal,
          context,
        )
      ).path,
    uploadAsset: async (assetId, signal) =>
      (
        await api<{ path: string }>(
          `${windowPath(session().target)}/inbox/asset`,
          { method: 'POST', body: JSON.stringify({ assetId }), signal },
          context,
        )
      ).path,
    paste: async (text, file, signal) => {
      await api(
        `${windowPath(session().target)}/paste`,
        { method: 'POST', body: JSON.stringify({ text, file }), signal },
        context,
      )
    },
    changed: (upload) => {
      if (upload && upload.state !== 'failed') pendingWrites.start(transfer, 'upload')
      else pendingWrites.stop(transfer, 'upload')
      // Last: a change of state may begin the next step, which reports here again.
      setState(session(), { upload })
    },
  })
}

/** A session with its screen, pointer devices and transfers; a card mounts it and adds a keyboard. */
export function createSession(
  target: Session['target'],
  settings: TerminalSettings,
  context: ApiContext,
): Session {
  const mirror = new CellMirror()
  const surface = document.createElement('div')
  surface.className = 'terminal-surface'
  Object.assign(surface.style, { transformOrigin: 'top left', width: '100%', height: '100%' })
  const painter = new CellPainter(surface, mirror, {
    font: terminalFont(terminalTextSize),
    theme: terminalTheme,
    onPaint: (revision) => painted(session, revision),
    onMetrics: () => schedulePresentation(session),
    // A selection gesture ending on a link selects.
    onLink: (uri) => {
      if (session.host?.isConnected && !session.state.transitioning && !session.selection.active)
        openTerminalLink(session, uri)
    },
  })
  const selection = new TerminalSelection(mirror, painter)
  /** May send pointer input: the user controls the window from this view. */
  const pointing = () => canWrite(session) && !session.state.transitioning
  const cell = (x: number, y: number) => painter.cellAt(x, y)
  const send = (data: string) => sendInput(session, data)
  const rowHeight = () =>
    mirror.rows ? painter.element.getBoundingClientRect().height / mirror.rows : 0
  const touching = () => session.mobile && session.magnified && pointing()
  const copyGesture = () => session.clipboard.touchSelectionCompleted()
  const touch = bindTerminalTouch(surface, {
    active: touching,
    mode: () => session.settings.touchMode,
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
    target: { ...target },
    logId: logIdentifier(target.terminalId),
    view: new TerminalView(uuid(), () => session.magnified),
    state: initialStatus(),
    listeners: new Set(),
    changed: () => {
      // Control can change without a DOM focus event.
      painter.setFocus(canWrite(session) && terminalInputHasFocus(inputElement(session)))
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
    selectionRevision: 0,
    presentationRevision: 0,
    readGeneration: 0,
    input: new TerminalInputHold(),
    selection,
    touch,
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
      enabled: () => session.settings.touchMode === 'touchpad',
      focus: () => focusTerminal(session),
      hover: () => session.settings.mouseHover,
      modifiers: () => session.state.modifiers,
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
      visible: () => clipboardVisible(session),
      controlsInput: () => canWrite(session),
      focused: () => inputActive(session),
      selection: () => selection.text,
      selects,
      programCopy: () => session.settings.programCopy,
      copyError: (clipboardError) => setState(session, { clipboardError }),
    }),
    reconnect: new TerminalReconnect({
      active: () => isShown(session),
      connect: (probe) => void connect(session, probe),
      waiting: (attempt) =>
        setState(session, {
          status: 'connecting',
          error: undefined,
          retryAttempt: attempt || undefined,
        }),
      failed: () => {
        session.view.forgetInput()
        setState(session, {
          status: 'disconnected',
          error: session.connectionError,
          retryAttempt: undefined,
        })
      },
      timeout: () => connectionFailed(session, t('terminal.connection.timeout')),
    }),
    uploads: terminalUploads(() => session, surface, context, transfer),
  }
  return session
}
