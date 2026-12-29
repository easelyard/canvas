import { defaultTerminalCell } from '../../../../shared/settings.ts'
import { cssColour, terminalThemes, type TerminalMode } from '../../../../shared/terminal-theme.ts'
import { uuid } from '../../api/api.ts'
import { showsCover, tallEnough } from '../../utils/terminal/resize-cover.ts'
import { log, logging } from '../../utils/log.ts'
import {
  fitTerminalGrid,
  placeFrame,
  sameTerminalGrid as sameGrid,
  type TerminalGrid,
} from '../../utils/terminal/terminal-geometry.ts'
import { normalizeContentZoom } from '../canvas/content-zoom.ts'
import { fontFeatures } from '../../utils/settings/font-catalog.ts'
import type { CellFontOptions } from '../../utils/terminal/cell-font.ts'
import { takenOver, online, paused, sessions, setState, type Session } from './terminal-session.ts'

// A view is a scaled projection of the shared native window, not its size owner. Only a
// maximized view asks for a size of its own, and gives it back when it ends.

/** The grid that fills this view's host at its font. */
function proposedSize(session: Session): TerminalGrid | undefined {
  const available = session.available
  if (!session.host?.isConnected || session.editing || !available) return
  if (!(available.width > 0 && available.height > 0)) return
  return fitTerminalGrid(available, session.painter.metrics)
}

/** The grid this view expects: its own maximized size, or its card's. */
function targetGrid(session: Session): TerminalGrid | undefined {
  if (!session.magnified) return takenOver(session) ? undefined : session.cardGrid
  if (session.focusResize?.suspended) return
  return proposedSize(session)
}

type PaintedFrame = NonNullable<Session['painted']>
type AvailableArea = NonNullable<Session['available']>

function frameMismatch(
  session: Session,
  painted: PaintedFrame,
  target: TerminalGrid | undefined,
  asking: boolean,
) {
  if (!target) return asking && !session.editing
  return session.magnified ? !tallEnough(painted, target) : !sameGrid(painted, target)
}

function transformOf(scale: number, top: number) {
  const parts: string[] = []
  if (scale !== 1) parts.push(`scale(${scale})`)
  if (top) parts.push(`translateY(${top}px)`)
  return parts.join(' ') || 'none'
}

function placePainted(
  session: Session,
  painted: PaintedFrame,
  available: AvailableArea,
  target: TerminalGrid | undefined,
  asking: boolean,
) {
  const cellWidth = painted.width / painted.cols
  const cellHeight = painted.height / painted.rows
  const { scale, top } = placeFrame({
    frame: painted,
    available,
    target: target
      ? { width: target.cols * cellWidth, height: target.rows * cellHeight }
      : undefined,
    direct: asking,
    upscale: session.magnified,
  })
  if (!(scale > 0)) return
  const { style } = session.surface
  style.width = `${painted.width}px`
  style.height = `${painted.height}px`
  const transform = transformOf(scale, top)
  if (logging() && style.transform !== transform)
    log('place', {
      w: session.logId,
      scale,
      top,
      asking,
      cols: painted.cols,
      rows: painted.rows,
      width: available.width,
      height: available.height,
    })
  style.transform = transform
}

/** Places the painted screen in the host, and covers a frame that is not the one to look at. */
export function present(session: Session) {
  if (!session.host?.isConnected) return
  const { painted, available } = session
  // A maximized view asks for the window's size until another view takes the window.
  const asking = session.magnified && !session.focusResize?.suspended
  const target = targetGrid(session)
  const mismatch = painted ? frameMismatch(session, painted, target, asking) : false
  const transitioning = showsCover({
    painted: !!session.state.screenReady,
    appShowing: !!session.appShowing,
    dragging: !!session.resizing,
    mismatch,
  })
  if (session.state.transitioning !== transitioning) {
    log('cover', {
      w: session.logId,
      on: transitioning,
      dragging: !!session.resizing,
      mismatch,
      cols: painted?.cols,
      rows: painted?.rows,
      targetCols: target?.cols,
      targetRows: target?.rows,
    })
    setState(session, { transitioning })
  }
  // The host is measured once its ResizeObserver first reports.
  if (paused(session) || !painted || !available) return
  placePainted(session, painted, available, target, asking)
}
export function schedulePresentation(session: Session) {
  if (session.cancelPresentation) return
  const view = session.surface.ownerDocument.defaultView
  if (!view) return
  const frame = view.requestAnimationFrame(() => {
    session.cancelPresentation = undefined
    updateFocusSize(session)
    present(session)
  })
  session.cancelPresentation = () => {
    view.cancelAnimationFrame(frame)
    session.cancelPresentation = undefined
  }
}

/** Asks for the grid that fills a maximized view, or for another when the view changed. */
export function updateFocusSize(session: Session) {
  if (
    takenOver(session) ||
    !session.magnified ||
    session.focusResize?.suspended ||
    !online(session)
  )
    return
  const proposed = proposedSize(session)
  if (!proposed) return
  if (!session.focusResize) {
    // The server renames a lease passed to this connection rather than taking the window again.
    session.handedLease = undefined
    session.focusResize = { token: uuid(), suspended: false, requested: proposed }
    session.connection!.send({
      type: 'focus-resize-begin',
      token: session.focusResize.token,
      ...proposed,
    })
    log('ask', { w: session.logId, ...proposed })
    return
  }
  const request = session.focusResize
  if (sameGrid(proposed, request.requested)) return
  request.requested = proposed
  session.connection!.send({ type: 'focus-resize-update', token: request.token, ...proposed })
  log('ask', { w: session.logId, ...proposed })
}
export function endFocusSize(session: Session) {
  const request = session.focusResize,
    handed = session.handedLease
  session.handedLease = undefined
  if (!request) {
    if (handed) session.connection?.send({ type: 'focus-resize-end', token: handed })
    return
  }
  session.focusResize = undefined
  session.connection?.send({ type: 'focus-resize-end', token: request.token })
  // The release the server reports next is this view's own, not another view taking the window.
  setState(session, {
    focusResize: undefined,
    presentation: request.suspended ? session.state.presentation : undefined,
  })
}

// Only the viewer's defaults change against a contrasting canvas. Explicit cell and
// window colours, program queries and recordings keep their original values.
const mixedThemes = {
  dark: { ...terminalThemes.dark, background: 0x20252d, foreground: 0xe0e4ea },
  light: { ...terminalThemes.light, background: 0xeff1f4 },
}
export let terminalTheme: (typeof mixedThemes)[TerminalMode] = terminalThemes.dark
export function setTerminalTheme(mode: TerminalMode, appearance: TerminalMode) {
  const theme = (mode === appearance ? terminalThemes : mixedThemes)[mode]
  if (theme === terminalTheme) return
  terminalTheme = theme
  document.documentElement.style.setProperty('--terminal-bg', cssColour(theme.background))
  for (const { painter, host } of sessions.values()) {
    painter.setTheme(theme)
    if (host) host.style.backgroundColor = painter.background
  }
}

// The content font every terminal shows; the app loads it before any terminal mounts.
let contentFont = { family: 'monospace', ligatures: false, features: fontFeatures(false) }
/** The size terminal text has wherever it is shown unzoomed: a card, and a recording played back. */
export const terminalTextSize = 12
const baseTerminalCell = defaultTerminalCell()
const fontSize = (session: Session, zoom: number) =>
  (terminalTextSize * (session.magnified ? normalizeContentZoom(zoom) : 100)) / 100
export const terminalFont = (size: number): CellFontOptions => ({
  ...contentFont,
  size,
  lineHeight: 1,
  targetCell: {
    width: (baseTerminalCell.width * size) / terminalTextSize,
    height: (baseTerminalCell.height * size) / terminalTextSize,
  },
})

function applyFont(session: Session, size: number) {
  session.fontSize = size
  session.painter.setFont(terminalFont(size))
  // Ask for the new grid now, so the old frame is covered before the new font is painted.
  updateFocusSize(session)
  present(session)
}
export function setTerminalFont(font: typeof contentFont) {
  if (
    font.family === contentFont.family &&
    font.ligatures === contentFont.ligatures &&
    font.features === contentFont.features
  )
    return
  contentFont = font
  for (const session of sessions.values()) applyFont(session, session.fontSize)
}
/** A maximized view's text size; every other view shows the shared window at the default size. */
export function setTerminalZoom(session: Session, percent: number) {
  const size = fontSize(session, percent)
  if (size === session.fontSize) return
  applyFont(session, size)
}
