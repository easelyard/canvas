import type {
  AutomationSessionView,
  AutomationTerminalView,
} from '../../../../shared/automation.ts'
import { isId } from '../../../../shared/ids.ts'
import type { Edit } from '../../../../shared/operations.ts'

export const objectKinds = ['terminal', 'canvas', 'note', 'asset'] as const
export type ObjectKind = (typeof objectKinds)[number]
export interface AutomationObject {
  id: string
  kind: ObjectKind
  name: string
  lastAt: number
  terminal?: AutomationTerminalView
  edit?: Edit
  assigned: boolean
}

export function sessionObjects(session: AutomationSessionView, edits: Edit[]) {
  const items = new Map<string, AutomationObject>()
  function get(id: string, kind: ObjectKind) {
    let item = items.get(id)
    if (!item) {
      item = { id, kind, name: '', lastAt: 0, assigned: false }
      items.set(id, item)
    }
    return item
  }
  for (const terminal of session.terminals) {
    const item = get(
      terminal.terminalId ?? terminal.runtimeId + '/' + terminal.windowId,
      'terminal',
    )
    item.terminal = terminal
    item.assigned = !!terminal.access
    item.name = terminal.window
    item.lastAt = terminal.lastAt
  }
  for (const edit of edits) {
    if (edit.sessionId === session.id) get(edit.id, edit.kind).edit = edit
  }
  function byId(id: string) {
    if (isId('terminal', id)) return items.get(id)
    if (isId('canvas', id)) return get(id, 'canvas')
    if (isId('asset', id)) return get(id, 'asset')
    if (isId('note', id)) return get(id, 'note')
  }
  for (const rule of session.rules ?? []) {
    const item = rule.scope && byId(rule.scope)
    if (item) item.assigned = true
  }
  for (const dot of session.timeline)
    for (const row of dot.rows) {
      if (row.kind !== 'event' || row.event !== 'operation' || !row.objectId) continue
      const item = byId(row.objectId)
      if (!item) continue
      item.lastAt = Math.max(item.lastAt, row.to)
      if (!item.name && row.label !== row.operation && row.label !== row.objectId)
        item.name = row.label
    }
  const rank = (item: AutomationObject) =>
    item.terminal?.taken || item.edit?.active ? 2 : item.assigned ? 1 : 0
  return [...items.values()].sort((a, b) => rank(b) - rank(a) || b.lastAt - a.lastAt)
}
