import type {
  AutomationSessionView,
  AutomationTerminalView,
} from '../../../../shared/automation.ts'
import { isId } from '../../../../shared/ids.ts'
import type { Edit, Permission } from '../../../../shared/operations.ts'

export const resourceKinds = ['terminal', 'canvas', 'note', 'asset'] as const
export type ResourceKind = (typeof resourceKinds)[number]
export interface AutomationResource {
  id: string
  kind: ResourceKind
  name: string
  lastAt: number
  terminal?: AutomationTerminalView
  edit?: Edit
  assigned: boolean
}

export function sessionResources(session: AutomationSessionView, edits: Edit[]) {
  const items = new Map<string, AutomationResource>()
  function get(id: string, kind: ResourceKind) {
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
  function resource(id: string, op: Permission) {
    if (isId('terminal', id)) return items.get(id)
    if (isId('canvas', id)) return get(id, 'canvas')
    if (isId('asset', id)) return get(id, 'asset')
    if (op.startsWith('notes.')) return get(id, 'note')
  }
  for (const rule of session.rules ?? []) {
    const item = rule.target && resource(rule.target, rule.operation)
    if (item) item.assigned = true
  }
  for (const dot of session.timeline)
    for (const row of dot.rows) {
      if (row.kind !== 'event' || row.event !== 'operation' || !row.resourceId) continue
      const item = resource(row.resourceId, row.operation)
      if (!item) continue
      item.lastAt = Math.max(item.lastAt, row.to)
      if (!item.name && row.resource !== row.operation && row.resource !== row.resourceId)
        item.name = row.resource
    }
  const rank = (item: AutomationResource) =>
    item.terminal?.taken || item.edit?.active ? 2 : item.assigned ? 1 : 0
  return [...items.values()].sort((a, b) => rank(b) - rank(a) || b.lastAt - a.lastAt)
}
