import type { AutomationPreset } from './automation.ts'

/** Commands offered to agents. TARGET is the id before the other options. */
export const operations = {
  capabilities: 'Show supported actions and effective policy',
  topology: 'List connections, runtimes, spaces and windows',
  presence: 'Show active devices and shared views',
  'devices.ls': 'List known devices',
  'devices.show': 'DEVICE',
  'devices.history': 'DEVICE [--before ID] [--limit N]',
  'terminals.create': 'RUNTIME --space ID [--name NAME] [--manage]',
  'terminals.rename': 'TERMINAL --name NAME',
  'terminals.close': 'TERMINAL',
  'canvases.ls': 'List canvases',
  'canvases.show': 'CANVAS',
  'canvases.create': '--name NAME [--manage]',
  'canvases.rename': 'CANVAS --name NAME',
  'canvases.take': 'CANVAS',
  'canvases.layout': 'CANVAS --nodes JSON',
  'canvases.add': 'CANVAS RESOURCE [--x N --y N]',
  'canvases.remove': 'CANVAS RESOURCE',
  'canvases.release': 'CANVAS',
  'canvases.undo': 'CANVAS',
  'notes.ls': 'List notes',
  'notes.read': 'NOTE',
  'notes.create': '[--canvas ID] [--title TITLE] [--text TEXT]',
  'notes.append': 'NOTE --text TEXT',
  'notes.check': 'NOTE --line N --checked true|false --version VERSION',
  'notes.edit': 'NOTE --text TEXT [--find TEXT] --version VERSION',
  'notes.take': 'NOTE',
  'notes.release': 'NOTE',
  'notes.undo': 'NOTE',
  'composer.show': 'TERMINAL',
  'composer.set': 'TERMINAL --text TEXT --draft ID --version N',
  'composer.append': 'TERMINAL --text TEXT',
  'composer.attach': 'TERMINAL --asset ID --path PATH --draft ID --version N [--section N]',
  'live.servers': 'List configured destinations',
  'live.start': 'TERMINAL --server ID [--stream ID]',
  'live.stop': 'TERMINAL',
  'recording.status': 'TERMINAL',
  'recording.start': 'TERMINAL',
  'recording.stop': 'TERMINAL',
  'dashcam.start': 'TERMINAL',
  'dashcam.save': 'TERMINAL',
  'dashcam.stop': 'TERMINAL',
} as const

export type Operation = keyof typeof operations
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
export type Decision = 'allow' | 'ask' | 'deny'
export interface Rule {
  operation: Permission
  target?: string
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
  ...(Object.keys(operations) as Operation[]),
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
    (read || ['composer', 'canvases.create', 'canvases.manage', 'notes.create'].includes(operation))
  )
    return 'allow'
  return 'ask'
}

/** View suspends write rights, including per-resource grants. Switching back restores the rules. */
export function effectiveDecision(
  preset: AutomationPreset,
  operation: Permission,
  rule?: Decision,
): Decision {
  const fallback = defaultDecision(preset, operation)
  return fallback === 'deny' ? 'deny' : (rule ?? fallback)
}
