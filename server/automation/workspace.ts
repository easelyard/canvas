// The one gate every operation on the workspace passes. What an operation is and does is its spec
// (operations/); who may do it, and when a person is asked, is decided here.
import { z } from 'zod'
import { readableName, type AutomationAnswer } from '../../shared/automation.ts'
import { idPattern, isId, parseId } from '../../shared/ids.ts'
import type { Edit, Operation, Permission } from '../../shared/operations.ts'
import { noteNodeSchema } from '../model.ts'
import type { AutomationSession } from './records.ts'
import { conflict, invalid, missing, Refused } from './refused.ts'
import type { Resolved } from './targets.ts'
import { specs } from './operations/index.ts'
import {
  assetOf,
  canvasOf,
  identifier,
  windowLabel,
  type OperationRequest,
  type OperationSpec,
  type Workspace,
} from './operations/spec.ts'

/** The session asking, and the people it can ask. */
interface Caller {
  /** The session now; it refuses when that ended or stopped waiting. */
  current(): AutomationSession
  /** Refuses unless the session may read the terminal, asking a person if need be. */
  read(terminal: Resolved): Promise<void>
  ask(
    permission: Permission,
    target: string,
    label: string,
    window?: Resolved['target'],
  ): Promise<AutomationAnswer>
}

/** Which edits an operation meets, by what it acts on. */
const editKinds: Partial<Record<OperationSpec['target'], Edit['kind']>> = {
  canvas: 'canvas',
  'optional-canvas': 'canvas',
  note: 'note',
}

/** The canonical ID of what a request names, or '' for nothing. */
function targetOf(
  { store }: Workspace,
  kind: OperationSpec['target'],
  named: string,
  args: Record<string, unknown>,
): string {
  switch (kind) {
    case 'note':
      return noteNodeSchema.shape.id.parse(named)
    case 'device':
      return z.string().regex(idPattern('device')).parse(named)
    case 'optional-canvas':
      return args.canvas === undefined ? '' : identifier.parse(args.canvas)
    case 'runtime': {
      const terminal = parseId('terminal', named)
      if (!terminal) return parseId('runtime', named) ?? ''
      const entry = store.directory.find(terminal)
      if (!entry) throw missing()
      return entry.runtimeId
    }
    default:
      return named
  }
}

async function resolveTarget(
  workspace: Workspace,
  spec: OperationSpec,
  named: string,
  args: Record<string, unknown>,
) {
  const terminal = spec.target === 'terminal' ? await workspace.targets.resolve(named) : undefined
  const target = terminal?.target.terminalId ?? targetOf(workspace, spec.target, named, args)
  return { terminal, target }
}

function permissionFor(spec: OperationSpec, operation: Operation, managed: boolean) {
  return (managed && spec.managePermission) || (spec.permission ?? operation)
}

function defaultLabel({ store, operation, target, terminal }: OperationRequest) {
  if (terminal) return windowLabel(terminal.target)
  if (specs[operation].target === 'canvas') return canvasOf(store, target).name
  if (specs[operation].target === 'note') return store.canvases.note(target)?.title || operation
  return target || operation
}

/**
 * Admits a request and runs it. The order is the security contract: a malformed or impossible
 * request is refused before a person is asked, and everything is checked again once they answered.
 */
export async function runOperation(
  workspace: Workspace,
  caller: Caller,
  operation: Operation,
  named: string,
  args: Record<string, unknown>,
): Promise<object> {
  const { store, records, edits, targets } = workspace
  const spec = specs[operation]
  const managed = args.manage === true
  if (managed && !spec.managePermission) throw invalid()
  if (spec.target === 'none' && named) throw invalid()
  const { terminal, target } = await resolveTarget(workspace, spec, named, args)
  const permission = permissionFor(spec, operation, managed)
  // A person decides on the activity of every device at once.
  const scope = permission === 'devices.history' ? '' : target

  const current = () => {
    const session = caller.current()
    if (
      records.decision(session, permission, scope) === 'deny' ||
      (managed && records.decision(session, operation, target) === 'deny') ||
      (terminal && !store.directory.find(target))
    )
      throw new Refused('automation-forbidden')
    return session
  }
  /** `covered` answers for the session unless a rule says otherwise. */
  const allow = async (
    right: Permission,
    id: string,
    subject: string,
    window?: Resolved['target'],
    covered = false,
  ) => {
    const session = current()
    const decision = records.decision(session, right, id)
    if (decision === 'deny') throw new Refused('automation-forbidden')
    if (decision === 'allow' || (covered && !records.rule(session.id, right, id))) return false
    const answer = await caller.ask(right, id, subject, window)
    if (answer === 'expired') throw new Refused('automation-timeout')
    if (answer === 'deny') throw new Refused('automation-denied')
    if (records.decision(current(), right, id) === 'deny') throw new Refused('automation-forbidden')
    return answer === 'once'
  }

  const session = caller.current()
  const request: OperationRequest = {
    ...workspace,
    operation,
    args,
    named,
    target,
    terminal,
    managed,
    session,
    current,
    allow,
  }
  const label = spec.label?.(request) ?? defaultLabel(request)
  const audit = (result: string) => {
    const { made } = request
    records.log.event(
      session.id,
      made && isId('terminal', made.id) ? targets.names(made.id) : terminal?.target,
      {
        event: 'operation',
        operation: permission === 'composer' ? operation : permission,
        objectId: (made?.id ?? target) || undefined,
        label: readableName(made ? made.name || operation : label),
        result,
      },
    )
    edits.publish()
  }

  const kind = editKinds[spec.target]
  const edit = kind && edits.find(kind, target)
  const generation = edit?.generation
  const mine = edit?.edit.sessionId === session.id
  const held = mine && edit.edit.active
  const checkEdit = () => {
    const latest = kind && edits.find(kind, target)
    if (spec.ends === 'release') return
    if (spec.ends === 'undo') {
      if (!mine || !edit.edit.undo || latest !== edit || edit.generation !== generation)
        throw conflict('undo')
      return
    }
    if (!spec.reads && latest?.edit.active && latest.edit.sessionId !== session.id)
      throw new Refused('automation-taken')
    if (held && (latest !== edit || !edit.edit.active)) throw new Refused('automation-not-taken')
  }
  const check = () => {
    request.session = current()
    checkEdit()
    spec.check?.(request)
    if (spec.requires?.includes('terminals.take')) {
      const holder = records.takeover({ terminalId: target })
      if (!holder) throw new Refused('automation-not-taken')
      if (holder.sessionId !== session.id) throw new Refused('automation-taken')
    }
    if (spec.requires?.includes('canvases.take')) edits.held(session, 'canvas', target)
  }

  const perform = async () => {
    check()
    if (terminal && spec.requires?.includes('terminals.read')) await caller.read(terminal)
    const asset = spec.asset?.(request)
    if (asset) await allow('assets.read', asset, assetOf(request, asset).name)
    const covered = (spec.ends === 'undo' && mine) || (!!spec.heldCovers && held)
    await allow(
      permission,
      scope,
      permission === 'devices.history' ? permission : label,
      terminal?.target,
      covered,
    )
    check()
    const result = await spec.run(request)
    if (!spec.unlogged) audit('ok')
    return result
  }
  try {
    return await perform()
  } catch (error) {
    if (records.session(session.id)) audit(error instanceof Refused ? error.reason : 'failed')
    throw error
  }
}
