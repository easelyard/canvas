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
  /** While inactive and undoable: how long until its undo ends, in milliseconds from the summary. */
  remainingMs?: number
  /** While inactive and undoable: when that deadline was last set. */
  changedAt?: number
}

export const objectKinds = ['terminal', 'canvas', 'note', 'asset'] as const
export type ObjectKind = (typeof objectKinds)[number]

// One selection replaces the whole group. A lower level explicitly caps higher rights,
// including when the preset is subsequently changed to Unsafe.
export const permissionLevels: Record<ObjectKind, Record<string, Permission[]>> = {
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

// Creating with --manage grants the highest level on the new object.
export const managementRights = {
  'canvases.create': Object.values(permissionLevels.canvas).flat(),
  'notes.create': Object.values(permissionLevels.note).flat(),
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
