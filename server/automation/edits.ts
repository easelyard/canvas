// What sessions changed on canvases and in notes: who holds one now, and how to undo it. Only
// geometry, cards, names and note text are reversible; windows and other content are not.
import type { Edit, Permission } from '../../shared/operations.ts'
import { layoutFields, type LayoutUpdate } from '../../shared/layout.ts'
import { canvasSchema, type Canvas, type CanvasNode, type TerminalNode } from '../model.ts'
import type { Store } from '../state.ts'
import type { AutomationRecords, AutomationSession } from './records.ts'
import { Refused } from './refused.ts'

/** How long an edit can be undone once its session let go. */
const UNDO_MS = 30_000

const takePermission: Record<Edit['kind'], Permission> = {
  canvas: 'canvases.take',
  note: 'notes.take',
}
const releaseOperation: Record<Edit['kind'], Permission> = {
  canvas: 'canvases.release',
  note: 'notes.release',
}

/** One session's edit of a canvas or note, with what was there before and what it left. */
export interface Change {
  edit: Edit
  at: number
  /** Counts the changes made under this edit: an undo approved before a later one no longer matches. */
  generation: number
  replaced: Set<string>
  before: Map<string, CanvasNode>
  after: Map<string, CanvasNode>
  // Shared sizes can outlive both the card and its membership on this canvas.
  resized: Map<string, { before: TerminalNode; after: TerminalNode }>
  note?: { before: string; after: string }
  rename?: { before: string; after: string }
}
interface Undone {
  restored: number
  skipped: number
}

const key = (kind: Edit['kind'], id: string) => kind + '/' + id
const geometryMatches = (a: CanvasNode, b: CanvasNode) => layoutFields.every((k) => a[k] === b[k])
export const nodeMap = (nodes: CanvasNode[]) => new Map(nodes.map((node) => [node.id, node]))

/** The layout fields one card changed, except a terminal's size, which a takeover may hold. */
function layoutPatch(nodeId: string, before: CanvasNode, after: CanvasNode) {
  const patch: LayoutUpdate = { id: nodeId }
  for (const field of layoutFields)
    if (
      before[field] !== after[field] &&
      (before.type !== 'terminal' || field === 'x' || field === 'y')
    )
      patch[field] = before[field]
  return Object.keys(patch).length > 1 ? patch : undefined
}

/** Whether someone else moved or placed the card since the session last did. */
export function changedCard(change: Change, node: CanvasNode) {
  const prior = change.after.get(node.id)
  return !prior || change.replaced.has(node.id) || !geometryMatches(prior, node)
}
/** The session changed something, which it can now undo; `placed` is the card it put there. */
export function edited(change: Change, placed?: CanvasNode) {
  if (placed) change.after.set(placed.id, placed)
  change.edit.undo = true
  change.generation++
  change.at = Date.now()
}

export class Edits {
  private readonly store: Store
  private readonly records: AutomationRecords
  private readonly changes = new Map<string, Change>()

  constructor(store: Store) {
    this.store = store
    this.records = store.automation
  }

  private expired(change: Change, now = Date.now()) {
    return !change.edit.active && now - change.at >= UNDO_MS
  }
  list(): Edit[] {
    const now = Date.now()
    const edits: Edit[] = []
    for (const [id, change] of this.changes) {
      if (this.expired(change, now)) {
        this.changes.delete(id)
        continue
      }
      const { edit } = change
      edits.push(
        edit.active || !edit.undo
          ? edit
          : { ...edit, remainingMs: change.at + UNDO_MS - now, changedAt: change.at },
      )
    }
    return edits
  }
  publish() {
    this.records.touched()
    this.store.publish()
  }

  find(kind: Edit['kind'], id: string): Change | undefined {
    const change = this.changes.get(key(kind, id))
    if (change && this.expired(change)) {
      this.changes.delete(key(kind, id))
      return undefined
    }
    return change
  }

  /** The session's edit, which an `active` one keeps other sessions out of until it lets go. */
  start(
    session: AutomationSession,
    kind: Edit['kind'],
    id: string,
    active: boolean,
    nodes: CanvasNode[] = [],
  ): Change {
    const change = this.find(kind, id)
    if (change?.edit.active) {
      if (change.edit.sessionId !== session.id) throw new Refused('automation-taken')
      return change
    }
    const next: Change = {
      edit: {
        kind,
        id,
        sessionId: session.id,
        name: session.name,
        active,
        undo: false,
        once: this.records.decision(session, takePermission[kind], id) === 'ask',
      },
      generation: 0,
      replaced: new Set(),
      before: nodeMap(nodes),
      after: nodeMap(nodes),
      resized: new Map(),
      at: Date.now(),
    }
    this.changes.set(key(kind, id), next)
    return next
  }

  /** The edit by which the session holds the canvas or note; it refuses without one. */
  held(session: AutomationSession, kind: Edit['kind'], id: string): Change {
    const change = this.find(kind, id)
    if (!change?.edit.active) throw new Refused('automation-not-taken')
    if (change.edit.sessionId !== session.id) throw new Refused('automation-taken')
    return change
  }

  /**
   * Records a note text write. Writes in a row by one session with nobody else changing the note
   * in between are one undo stretch; otherwise a new stretch starts from what is actually there.
   */
  wrote(session: AutomationSession, id: string, before: string, after: string): Change {
    const existing = this.find('note', id)
    if (existing?.edit.active && existing.edit.sessionId !== session.id)
      throw new Refused('automation-taken')
    const now = Date.now()
    const stretch =
      existing?.edit.sessionId === session.id &&
      existing.note?.after === before &&
      (existing.edit.active || now - existing.at < UNDO_MS)
    if (stretch) {
      existing.note = { before: existing.note!.before, after }
      edited(existing)
      return existing
    }
    const active = existing?.edit.active ?? false
    const next: Change = {
      edit: {
        kind: 'note',
        id,
        sessionId: session.id,
        name: session.name,
        active,
        undo: true,
        once: active
          ? existing!.edit.once
          : this.records.decision(session, takePermission.note, id) === 'ask',
      },
      generation: 1,
      replaced: new Set(),
      before: new Map(),
      after: new Map(),
      resized: new Map(),
      note: { before, after },
      at: now,
    }
    this.changes.set(key('note', id), next)
    return next
  }

  /** Removing and re-adding the same object is a new placement, even at identical coordinates. */
  unplaced(canvas: string, id: string) {
    const change = this.find('canvas', canvas)
    if (change?.after.has(id)) change.replaced.add(id)
  }

  private release(change: Change) {
    const { edit } = change
    edit.active = false
    change.at = Date.now()
    if (!edit.undo) this.changes.delete(key(edit.kind, edit.id))
  }

  /** Lets go of what sessions that ended, or lost the right, still hold. */
  reconcile(sessions: ReadonlyMap<string, AutomationSession>) {
    let changed = false
    for (const change of this.changes.values()) {
      const { edit } = change
      if (!edit.active) continue
      const session = sessions.get(edit.sessionId)
      const decision = session && this.records.decision(session, takePermission[edit.kind], edit.id)
      if (decision === 'allow' || (decision === 'ask' && edit.once)) continue
      this.release(change)
      changed = true
    }
    if (changed) this.publish()
  }

  /** Lets go of idle edits, and forgets those too old to undo. */
  sweep() {
    const now = Date.now()
    const idle = this.store.settings().automation.takeoverIdleMinutes * 60000
    let changed = false
    for (const [id, change] of this.changes) {
      if (now - change.at < (change.edit.active ? idle : UNDO_MS)) continue
      if (change.edit.active) this.release(change)
      else this.changes.delete(id)
      changed = true
    }
    if (changed) this.publish()
  }

  /**
   * Ends the session's edit, undoing it when asked; nothing when it has none. `manual` when a
   * person does: a session allowed to take it must then ask to take it again.
   */
  stop(
    { kind, id, sessionId, undo }: Pick<Edit, 'kind' | 'id' | 'sessionId' | 'undo'>,
    manual = false,
  ): Undone | undefined {
    const change = this.find(kind, id)
    if (!change || change.edit.sessionId !== sessionId) return
    if (!change.edit.active && !undo) {
      // A person keeping a finished edit ends its undo everywhere, as closing its countdown does.
      if (!manual) return
      this.changes.delete(key(kind, id))
      this.publish()
      return { restored: 0, skipped: 0 }
    }
    const wasActive = change.edit.active
    this.release(change)
    try {
      let undone: Undone = { restored: 0, skipped: 0 }
      if (undo) {
        undone = kind === 'canvas' ? this.undoCanvas(change) : this.undoNote(change)
        this.changes.delete(key(kind, id))
      }
      const session = manual && this.records.session(sessionId)
      if (session) {
        const permission = takePermission[kind]
        if (wasActive && this.records.decision(session, permission, id) === 'allow')
          this.records.setRule(sessionId, permission, id, 'ask')
        this.records.log.event(sessionId, undefined, {
          event: 'operation',
          operation: releaseOperation[kind],
          label: this.records.objectName(id),
          objectId: id,
          result: undo ? 'undo' : 'revoked',
        })
      }
      return undone
    } finally {
      this.publish()
    }
  }

  /** A resize takeover holds the shared window size, so a size the edit changed stays. */
  private resizeHeld(before: CanvasNode, after: CanvasNode) {
    if (before.type !== 'terminal' || after.type !== 'terminal') return false
    if (before.width === after.width && before.height === after.height) return false
    return this.store.automation.takeover({ terminalId: before.id })
  }

  /** Restores one card to how the edit found it; `unchanged` when the edit left it as found. */
  private undoNode(
    change: Change,
    nodeId: string,
    canvas: Canvas | undefined,
    current: Map<string, CanvasNode>,
    patches: LayoutUpdate[],
  ): { outcome: 'restored' | 'skipped' | 'unchanged'; membership: boolean } {
    const before = change.before.get(nodeId),
      after = change.after.get(nodeId),
      now = current.get(nodeId)
    if (before && after && geometryMatches(before, after))
      return { outcome: 'unchanged', membership: false }
    if (
      !canvas ||
      change.replaced.has(nodeId) ||
      (after ? !now || !geometryMatches(now, after) : !!now) ||
      (before && !after && !this.store.canvases.exists(before))
    )
      return { outcome: 'skipped', membership: false }
    if (!before || !after) {
      if (before) current.set(nodeId, before)
      else current.delete(nodeId)
      return { outcome: 'restored', membership: true }
    }
    if (this.resizeHeld(before, after)) return { outcome: 'skipped', membership: false }
    const patch = layoutPatch(nodeId, before, after)
    if (patch) patches.push(patch)
    return { outcome: 'restored', membership: false }
  }

  /** Window sizes a terminal card had before and after the edit, where a takeover lets go. */
  private undoResize(change: Change) {
    const { canvases, directory } = this.store
    let resized = false
    for (const { before, after } of change.resized.values()) {
      if (change.replaced.has(before.id) || !directory.find(before.id)) continue
      if (this.store.automation.takeover({ terminalId: before.id })) continue
      const size = canvases.windowSize(before.id)
      for (const field of ['width', 'height'] as const) {
        if (before[field] === after[field] || size[field] !== after[field]) continue
        canvases.setWindowSize(before.id, { [field]: before[field] })
        resized = true
      }
    }
    return resized
  }

  /** Puts back whatever nobody changed since; on a canvas since deleted, nothing. */
  private undoCanvas(change: Change): Undone {
    const { canvases } = this.store
    const { id } = change.edit
    const canvas = canvases.get(id)
    const current = nodeMap(canvas?.nodes.map((node) => canvases.sized(node)) ?? [])
    const patches: LayoutUpdate[] = []
    let restored = 0,
      skipped = 0,
      membership = false
    if (change.rename) {
      if (canvas?.name === change.rename.after) {
        canvas.name = change.rename.before
        membership = true
        restored++
      } else skipped++
    }
    // Remove additions first so a replacement cannot mask a removed reference.
    for (const nodeId of new Set([...change.after.keys(), ...change.before.keys()])) {
      const step = this.undoNode(change, nodeId, canvas, current, patches)
      if (step.outcome === 'restored') restored++
      else if (step.outcome === 'skipped') skipped++
      if (step.membership) membership = true
    }
    if (!canvas) return { restored, skipped }
    if (membership) canvases.save(canvasSchema.parse({ ...canvas, nodes: [...current.values()] }))
    if (patches.length) canvases.applyLayout(id, patches)
    if (this.undoResize(change)) this.store.publish(true)
    return { restored, skipped }
  }

  /** Puts the text back, unless someone changed it since. */
  private undoNote({ edit, note }: Change): Undone {
    if (!note) return { restored: 0, skipped: 0 }
    const current = this.store.canvases.note(edit.id)
    if (current?.content !== note.after) return { restored: 0, skipped: 1 }
    this.store.canvases.saveNote({ ...current, content: note.before })
    return { restored: 1, skipped: 0 }
  }
}
