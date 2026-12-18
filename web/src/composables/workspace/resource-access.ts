import type { AutomationSessionView, AutomationWindow } from '../../../../shared/automation.ts'
import { effectiveDecision, type Decision, type Permission } from '../../../../shared/operations.ts'
import type {
  AutomationResource,
  ResourceKind,
} from '../../utils/workspace/automation-resources.ts'
import { api, segment } from '../../api/api.ts'
import { t } from '../../plugins/i18n.ts'

export const resourceIcons = {
  terminal: 'i-lucide-square-terminal',
  canvas: 'i-lucide-layout-dashboard',
  note: 'i-lucide-sticky-note',
  asset: 'i-lucide-box',
}
export const resourceTitle = (kind: ResourceKind) => t('automation.kind.' + kind)

// One selection replaces the whole group. A lower level explicitly caps higher rights,
// including when the preset is subsequently changed to Unsafe.
const bundles: Record<ResourceKind, Record<string, Permission[]>> = {
  terminal: { read: ['terminals.read'], take: ['terminals.take'] },
  canvas: {
    view: ['canvases.show'],
    arrange: [
      'canvases.take',
      'canvases.layout',
      'canvases.add',
      'canvases.remove',
      'canvases.rename',
      'canvases.undo',
      'notes.create',
    ],
  },
  note: {
    read: ['notes.read'],
    edit: ['notes.edit', 'notes.append', 'notes.check', 'notes.undo'],
    take: ['notes.take'],
  },
  asset: { read: ['assets.read'], manage: ['assets.push', 'assets.remove'] },
}

export function levels(session: AutomationSessionView, kind: ResourceKind) {
  return ['default', 'block', ...Object.keys(bundles[kind])].map((value) => ({
    value,
    label:
      value === 'default' ? t('terminal.settings.inherit') : t('automation.' + value + 'Access'),
    disabled: session.preset === 'view' && !['default', 'block', 'read', 'view'].includes(value),
  }))
}

export function decisionFor(
  session: AutomationSessionView,
  operation: Permission,
  target?: string,
) {
  const rules = session.rules ?? []
  return effectiveDecision(
    session.preset,
    operation,
    rules.find((r) => r.operation === operation && r.target === target)?.decision ??
      rules.find((r) => r.operation === operation && !r.target)?.decision,
  )
}
export function selectedLevel(session: AutomationSessionView, item: AutomationResource) {
  const { kind, id, terminal } = item
  const groups = Object.entries(bundles[kind])
  const rules = session.rules?.filter((r) => r.target === id) ?? []
  if (terminal) {
    if (rules.some((r) => r.operation === 'terminals.read' && r.decision === 'deny')) return 'block'
    return terminal.access === 'take' && session.preset === 'view'
      ? 'read'
      : (terminal.access ?? 'default')
  }
  if (!rules.some((r) => groups.some(([, ops]) => ops.includes(r.operation)))) return 'default'
  const decisions = groups.map(([, ops]) => ops.map((op) => decisionFor(session, op, id)))
  for (let i = -1; i < groups.length; i++) {
    if (decisions.every((ops, index) => ops.every((d) => d === (index <= i ? 'allow' : 'deny'))))
      return groups[i]?.[0] ?? 'block'
  }
  return 'custom'
}

export function saveRules(
  session: string,
  target: string | undefined,
  rules: { operation: Permission; decision: Decision | null }[],
) {
  return api('/api/automation/sessions/' + segment(session) + '/rule', {
    method: 'PUT',
    body: JSON.stringify({ target, rules }),
  })
}
export function saveLevel(
  session: string,
  kind: ResourceKind,
  target: string | AutomationWindow,
  level: string,
) {
  if (typeof target !== 'string') {
    const access = level === 'default' ? null : level === 'block' ? 'deny' : level
    return api('/api/automation/sessions/' + segment(session) + '/grant', {
      method: 'PUT',
      body: JSON.stringify({ runtimeId: target.runtimeId, windowId: target.windowId, access }),
    })
  }
  const groups = Object.entries(bundles[kind])
  const index = groups.findIndex(([key]) => key === level)
  const rules = groups.flatMap(([, ops], i) => {
    const decision: Decision | null = level === 'default' ? null : i <= index ? 'allow' : 'deny'
    return ops.map((operation) => ({ operation, decision }))
  })
  return saveRules(session, target, rules)
}
