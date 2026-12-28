// Where each pane's text lies in the window grid browsers mirror, for their own content reads.
import type { ClientShellSnapshot, PaneSurfaceFrame, SurfaceRect } from './herdr/wire.ts'
import { popupInnerRect } from './herdr/screen.ts'
import type { PaneRef } from '../shared/pane-context.ts'
import { isAbsolutePath } from '../shared/machine-path.ts'
import type { PaneMap, PaneMapPane } from '../shared/window-content.ts'

const clean = (value: string) => value.replace(/[\x00-\x1f\x7f-\x9f]/gu, ' ')

/** A pane's label and working directory, preferring its foreground program's directory. */
export function paneDetails(
  snapshot: ClientShellSnapshot,
  tabId: string,
  paneId: string,
): Pick<PaneMapPane, 'name' | 'cwd'> | undefined {
  const metadata = snapshot.panes.find((item) => item.pane_id === paneId && item.tab_id === tabId)
  if (!metadata) return
  const cwd = isAbsolutePath(metadata.foreground_cwd)
    ? metadata.foreground_cwd
    : isAbsolutePath(metadata.cwd)
      ? metadata.cwd
      : undefined
  const name = typeof metadata.label === 'string' ? clean(metadata.label).slice(0, 200) : ''
  return { name, ...(cwd ? { cwd } : {}) }
}

/** Read the clicked pane or the focused one without changing focus or scanning the grid. */
export function paneDirectory(
  surface: PaneSurfaceFrame,
  snapshot: ClientShellSnapshot,
  tabId: string,
  target?: PaneRef,
) {
  if (surface.popup || (target && target.bootId !== snapshot.boot_id)) return
  const pane = surface.panes.find((p) => (target ? p.pane_id === target.paneId : p.focused))
  return pane && paneDetails(snapshot, tabId, pane.pane_id)?.cwd
}

/** The cells of `rect` that `other` overlaps, as pane-relative row runs. */
function overlap(rect: SurfaceRect, other: SurfaceRect | null): PaneMapPane['covered'] {
  if (!other) return
  const left = Math.max(rect.x, other.x),
    right = Math.min(rect.x + rect.width, other.x + other.width),
    top = Math.max(rect.y, other.y),
    bottom = Math.min(rect.y + rect.height, other.y + other.height)
  if (left >= right || top >= bottom) return
  return Array.from({ length: bottom - top }, (_, row) => [
    top - rect.y + row,
    left - rect.x,
    right - rect.x,
  ])
}

/**
 * A herdr TUI window: tiled panes, or the popup alone while one is open, since the popup hides
 * the panes beneath it from the window's content.
 */
export function surfacePaneMap(
  surface: PaneSurfaceFrame,
  snapshot: ClientShellSnapshot,
  tabId: string,
  layout: string,
): PaneMap {
  const { width: cols, height: rows } = surface.frame
  if (surface.popup) {
    const rect = popupInnerRect(surface)
    return {
      layout,
      cols,
      rows,
      panes: rect
        ? [{ id: surface.popup.terminal_id, name: clean(surface.popup.title), rect }]
        : [],
    }
  }
  return {
    layout,
    cols,
    rows,
    panes: surface.panes.flatMap((pane) => {
      const details = paneDetails(snapshot, tabId, pane.pane_id)
      if (!details) return []
      const covered = overlap(pane.inner_rect, pane.scrollbar_rect)
      return [
        { id: pane.pane_id, ...details, rect: pane.inner_rect, ...(covered ? { covered } : {}) },
      ]
    }),
  }
}
