import { t } from '../plugins/i18n.ts'
import type { NoteColor, PaneSnapshot, ProgramStatus } from '../api/types.ts'

export function noteColor(color: NoteColor) {
  return `var(--note-${color}, var(--note-yellow))`
}

export function statusLabel(status: ProgramStatus) {
  return t(`terminal.status.${status}`)
}
export function statusColor(status: ProgramStatus) {
  return `var(--status-${status})`
}
export function paneLabel(pane: PaneSnapshot) {
  return [...new Set([paneName(pane), pane.agent, statusLabel(pane.status)].filter(Boolean))].join(
    ' · ',
  )
}

export function paneShortId(pane: PaneSnapshot) {
  return pane.id.split(':').at(-1) || pane.id
}
export function paneName(pane: PaneSnapshot) {
  const name = pane.name.trim()
  return name && !/^\d+$/.test(name)
    ? name
    : t('terminal.pane', { name: name || paneShortId(pane) })
}
