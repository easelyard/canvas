// What an operation on the workspace is: what it acts on, the right it needs, and what it does.
// The gate (../workspace.ts) enforces everything here but `run`, in one order for all of them.
import { z } from 'zod'
import type { AutomationLogTarget } from '../../../shared/automation.ts'
import {
  managementRights,
  type Edit,
  type Operation,
  type Permission,
} from '../../../shared/operations.ts'
import { isSystemCanvas } from '../../../shared/system-canvases.ts'
import { assetInScope, cliSettingsOf } from '../../cli-permissions.ts'
import type { LiveService } from '../../live.ts'
import type { Canvas, Connection } from '../../model.ts'
import type { RecordingService } from '../../recording.ts'
import { nameSchema } from '../../routes/schemas.ts'
import type { Store } from '../../state.ts'
import type { Edits } from '../edits.ts'
import type { AutomationRecords, AutomationSession } from '../records.ts'
import { missing, Refused } from '../refused.ts'
import type { Resolved, Targets } from '../targets.ts'

/** What operations work with. */
export interface Workspace {
  store: Store
  records: AutomationRecords
  edits: Edits
  targets: Targets
  recordings: Pick<RecordingService, 'current' | 'start' | 'stop' | 'clip'>
  live: Pick<LiveService, 'servers' | 'current' | 'start' | 'stop'>
}

/** One request of an operation, as the gate admits it. */
export interface OperationRequest extends Workspace {
  operation: Operation
  args: Record<string, unknown>
  /** What the request named. */
  named: string
  /** The canonical ID of what it acts on, or '' for nothing. */
  target: string
  /** The target's address in its runtime, when it is a terminal. */
  terminal?: Resolved
  /** The session wants every right on what it creates. */
  managed: boolean
  /** The session as the gate last checked it. */
  session: AutomationSession
  /** The session now; it refuses when that ended, or lost the right to go on. */
  current(): AutomationSession
  /** Refuses unless the session may, asking a person if need be; true when allowed only once. */
  allow(
    permission: Permission,
    id: string,
    label: string,
    window?: AutomationLogTarget,
  ): Promise<boolean>
  /** What a creating operation made, which the log then names. */
  made?: { id: string; name: string }
}

export interface OperationSpec {
  /** A 'runtime' is named by itself or by one of its terminals, an 'optional-canvas' by `args`. */
  target: 'none' | 'canvas' | 'note' | 'terminal' | 'device' | 'runtime' | 'optional-canvas'
  /** What a rule or prompt names; the operation itself by default. */
  permission?: Permission
  /** What it needs instead to be `managed`, which only a creating operation can be. */
  managePermission?: Permission
  /** Rights it needs besides: what is taken must be held, and a read may be asked for. */
  requires?: Permission[]
  /** The Asset it uses, which the session must be allowed to read. */
  asset?(request: OperationRequest): string | undefined
  /** An edit the session holds answers for it, without a prompt. */
  heldCovers?: true
  /** Another session's edit does not keep it out. */
  reads?: true
  /** It lets go of the session's edit, or undoes it. */
  ends?: 'release' | 'undo'
  /** It only tells the session its own rights, which the log need not say. */
  unlogged?: true
  /** How the log and prompts name it; what it acts on by default. It refuses malformed requests. */
  label?(request: OperationRequest): string
  /** Refuses what cannot work: before a person is asked, and again once they answered. */
  check?(request: OperationRequest): void
  run(request: OperationRequest): object | Promise<object>
}

export const identifier = z.string().min(1).max(300)
export const nameOf = (name: unknown) => nameSchema.parse({ name }).name
export const windowLabel = ({ connection, window }: AutomationLogTarget) =>
  [connection, window].join(' / ')

/** A canvas people made, with its windows at their shared sizes. */
export function canvasOf({ canvases }: Store, id: string): Canvas {
  const canvas = canvases.get(id)
  if (!canvas || isSystemCanvas(id)) throw missing()
  return { ...canvas, nodes: canvas.nodes.map((node) => canvases.sized(node)) }
}

/** Where a new card goes when nobody says: under every other. */
export const belowCards = (canvas?: Canvas) =>
  Math.max(80, ...(canvas?.nodes ?? []).map((node) => node.y + node.height + 24))

/** An Asset the session may read, within what its connection's CLI may use. */
export function assetOf({ store, records, session }: OperationRequest, id: string) {
  if (records.decision(session, 'assets.read', id) === 'deny')
    throw new Refused('automation-forbidden')
  const asset = store.assets.get(id)
  const connection = store.get<Connection>('connection', session.connectionId)
  if (
    !asset ||
    !connection ||
    !assetInScope(cliSettingsOf(store, connection).assets, connection, asset, store)
  )
    throw missing()
  return asset
}

/** Lets the session do anything with what it made, but for what a person already decided. */
export function manage(
  { records, session }: OperationRequest,
  operation: keyof typeof managementRights,
  id: string,
) {
  const rules = managementRights[operation]
    .filter((right) => !records.rule(session.id, right, id))
    .map((right) => ({ operation: right, decision: 'allow' as const }))
  if (rules.length) records.setRules(session.id, id, rules)
}

/** Letting go of a canvas or note, or undoing what the session changed there. */
export const ending = (kind: Edit['kind'], ends: 'release' | 'undo'): OperationSpec => ({
  target: kind,
  ends,
  run: ({ edits, session, target }) =>
    edits.stop({ kind, id: target, sessionId: session.id, undo: ends === 'undo' }) ?? {
      restored: 0,
      skipped: 0,
    },
})
