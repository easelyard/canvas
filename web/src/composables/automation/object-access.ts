import type { AutomationSessionView } from '../../../../shared/automation.ts'
import {
  effectiveDecision,
  permissionLevels,
  type Decision,
  type Permission,
  type ObjectKind,
} from '../../../../shared/operations.ts'
import type { AutomationObject } from '../../utils/automation/automation-objects.ts'
import { api, segment } from '../../api/api.ts'
import { t } from '../../plugins/i18n.ts'

export const objectIcons = {
  terminal: 'i-lucide-square-terminal',
  canvas: 'i-lucide-layout-dashboard',
  note: 'i-lucide-sticky-note',
  asset: 'i-lucide-box',
}
export const objectTitle = (kind: ObjectKind) => t(`automation.kind.${kind}`)

export function levels(session: AutomationSessionView, kind: ObjectKind) {
  return ['default', 'block', ...Object.keys(permissionLevels[kind])].map((value) => ({
    value,
    label: value === 'default' ? t('terminal.settings.inherit') : t(`automation.${value}Access`),
    disabled: session.preset === 'view' && !['default', 'block', 'read', 'view'].includes(value),
  }))
}

export function decisionFor(session: AutomationSessionView, operation: Permission, scope?: string) {
  const rules = session.rules ?? []
  return effectiveDecision(
    session.preset,
    operation,
    rules.find((r) => r.operation === operation && r.scope === scope)?.decision ??
      rules.find((r) => r.operation === operation && !r.scope)?.decision,
  )
}
/** An object's own stored rule, without the preset or session-wide fallback. */
function scopedDecision(session: AutomationSessionView, operation: Permission, scope: string) {
  return (
    session.rules?.find((r) => r.operation === operation && r.scope === scope)?.decision ??
    'default'
  )
}
function matchLevel(groups: [string, Permission[]][], decisions: Decision[][]) {
  for (let i = -1; i < groups.length; i++) {
    if (decisions.every((ops, index) => ops.every((d) => d === (index <= i ? 'allow' : 'deny'))))
      return groups[i]?.[0] ?? 'block'
  }
}

export function inheritedLevel(session: AutomationSessionView, kind: ObjectKind) {
  const groups = Object.entries(permissionLevels[kind])
  const decisions = groups.map(([, ops]) => ops.map((op) => decisionFor(session, op)))
  return matchLevel(groups, decisions)
}

export function selectedLevel(session: AutomationSessionView, item: AutomationObject) {
  const { kind, id, terminal } = item
  const groups = Object.entries(permissionLevels[kind])
  const rules = session.rules?.filter((r) => r.scope === id) ?? []
  if (terminal) {
    if (rules.some((r) => r.operation === 'terminals.read' && r.decision === 'deny')) return 'block'
    return terminal.access ?? 'default'
  }
  if (!rules.some((r) => groups.some(([, ops]) => ops.includes(r.operation)))) return 'default'
  const decisions = groups.map(([, ops]) =>
    ops.map((op) => scopedDecision(session, op, id) as Decision),
  )
  return matchLevel(groups, decisions) ?? 'custom'
}

export function saveRules(
  session: string,
  scope: string | undefined,
  rules: { operation: Permission; decision: Decision | null }[],
) {
  return api('/api/automation/sessions/' + segment(session) + '/rule', {
    method: 'PUT',
    body: JSON.stringify({ scope, rules }),
  })
}
export function saveLevel(session: string, kind: ObjectKind, scope: string, level: string) {
  if (kind === 'terminal') {
    const access = level === 'default' ? null : level === 'block' ? 'deny' : level
    return api('/api/automation/sessions/' + segment(session) + '/grant', {
      method: 'PUT',
      body: JSON.stringify({ terminalId: scope, access }),
    })
  }
  const groups = Object.entries(permissionLevels[kind])
  const index = groups.findIndex(([key]) => key === level)
  const rules = groups.flatMap(([, ops], i) => {
    const decision: Decision | null = level === 'default' ? null : i <= index ? 'allow' : 'deny'
    return ops.map((operation) => ({ operation, decision }))
  })
  return saveRules(session, scope, rules)
}
