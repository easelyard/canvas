import type { AutomationPreset } from './automation.ts'

export const operations = [
  'capabilities',
  'topology',
  'presence',
  'devices.ls',
  'devices.show',
  'devices.history',
  'terminals.create',
  'terminals.rename',
  'terminals.close',
  'canvases.ls',
  'canvases.show',
  'canvases.create',
  'canvases.rename',
  'canvases.take',
  'canvases.layout',
  'canvases.add',
  'canvases.remove',
  'canvases.release',
  'canvases.undo',
  'notes.ls',
  'notes.read',
  'notes.create',
  'notes.append',
  'notes.check',
  'notes.edit',
  'notes.take',
  'notes.release',
  'notes.undo',
  'composer.show',
  'composer.set',
  'composer.append',
  'composer.attach',
  'live.servers',
  'live.start',
  'live.stop',
  'recording.status',
  'recording.start',
  'recording.stop',
  'dashcam.start',
  'dashcam.save',
  'dashcam.stop',
] as const

export type Operation = (typeof operations)[number]
export const assetPermissions = ['assets.read', 'assets.push', 'assets.remove'] as const
export type Permission =
  | (typeof assetPermissions)[number]
  | Operation
  | 'composer'
  | 'terminals.read'
  | 'terminals.take'
  | 'terminals.resize'
  | 'terminals.manage'
  | 'canvases.manage'
  | 'notes.manage'
export type Decision = 'allow' | 'ask' | 'deny'
export interface Rule {
  operation: Permission
  scope?: string
  decision: Decision
}
export interface Edit {
  kind: 'canvas' | 'note'
  id: string
  sessionId: string
  name: string
  active: boolean
  once: boolean
  undo: boolean
}

export const permissions: Permission[] = [
  ...assetPermissions,
  'composer',
  'terminals.read',
  'terminals.take',
  'terminals.resize',
  'terminals.manage',
  'canvases.manage',
  'notes.manage',
  ...operations,
].filter(
  (op) =>
    !op.startsWith('composer.') &&
    !['devices.ls', 'devices.show'].includes(op) &&
    !['capabilities', 'canvases.release', 'notes.release'].includes(op),
) as Permission[]

export function defaultDecision(preset: AutomationPreset, operation: Permission): Decision {
  if (operation === 'capabilities' || operation.endsWith('.release')) return 'allow'
  if (operation.startsWith('devices.'))
    return preset === 'view' || preset === 'assist' ? 'ask' : 'allow'
  if (preset === 'unsafe') return 'allow'
  if (['topology', 'canvases.ls', 'notes.ls'].includes(operation)) return 'allow'
  const read = [
    'terminals.read',
    'assets.read',
    'canvases.show',
    'notes.read',
    'recording.status',
    'presence',
  ].includes(operation)
  if (preset === 'view') return read ? 'allow' : 'deny'
  if (
    preset === 'auto' &&
    (read ||
      ['composer', 'canvases.create', 'canvases.manage', 'notes.create', 'notes.manage'].includes(
        operation,
      ))
  )
    return 'allow'
  return 'ask'
}

/** View suspends write rights, including object grants. Switching back restores the rules. */
export function effectiveDecision(
  preset: AutomationPreset,
  operation: Permission,
  rule?: Decision,
): Decision {
  const fallback = defaultDecision(preset, operation)
  return fallback === 'deny' ? 'deny' : (rule ?? fallback)
}
