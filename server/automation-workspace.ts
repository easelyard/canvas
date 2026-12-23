import { hash, randomBytes } from 'node:crypto'
import { z } from 'zod'
import { readableName, type AutomationAnswer } from '../shared/automation.ts'
import {
  effectiveDecision,
  managementRights,
  permissions,
  operations,
  type Edit,
  type Operation,
  type Permission,
} from '../shared/operations.ts'
import { assetCardSize } from '../shared/assets.ts'
import { layoutFields, type LayoutUpdate } from '../shared/layout.ts'
import { isSystemCanvas, systemCanvases } from '../shared/system-canvases.ts'
import { attachmentToken, attachmentTokens } from '../shared/attachment.ts'
import { divider, markdownLines, sectionAt, sectionBreaks } from '../shared/sections.ts'
import { assetInScope, cliSettingsOf } from './cli-permissions.ts'
import type { AutomationSession } from './automation-records.ts'
import type { AutomationOptions, Resolved } from './automation.ts'
import { newId, isId, parseId, idPattern } from '../shared/ids.ts'
import {
  connectionKey,
  canvasSchema,
  noteNodeSchema,
  defaultNoteLayout,
  type Canvas,
  type CanvasNode,
  type Connection,
  type RuntimeConnection,
  type TerminalNode,
} from './model.ts'
import { composerSchema, layoutSchema, nameSchema, notePatchSchema } from './routes/schemas.ts'
import * as runtimes from './runtimes.ts'

export class Refused extends Error {
  readonly reason
  readonly extra
  constructor(reason: string, extra: Record<string, unknown> = {}) {
    super(reason)
    this.reason = reason
    this.extra = extra
  }
}

interface RequestContext {
  current(): AutomationSession
  resolve(id: string): Promise<Resolved>
  target(id: string): Resolved['target'] | undefined
  read(window: Resolved): Promise<void>
  listings(): Promise<Array<{ runtime: RuntimeConnection; snapshot: runtimes.RuntimeSnapshot }>>
  ask(
    operation: Permission,
    target: string,
    label: string,
    window?: Resolved['target'],
  ): Promise<AutomationAnswer>
}

interface Change {
  edit: Edit
  at: number
  replaced: Set<string>
  before: Map<string, CanvasNode>
  after: Map<string, CanvasNode>
  // Shared sizes can outlive both the card and its membership on this canvas.
  resized: Map<string, { before: TerminalNode; after: TerminalNode }>
  note?: { before: string; after: string }
  rename?: { before: string; after: string }
}
const conflict = (detail?: string) => new Refused('automation-conflict', { detail })
const invalid = () => new Refused('automation-invalid')
const missing = () => new Refused('automation-target-not-found')
const identifier = z.string().min(1).max(300)
const version = (text: string) => hash('sha256', text).slice(0, 16)
const geometryMatches = (a: CanvasNode, b: CanvasNode) => layoutFields.every((k) => a[k] === b[k])
function changedCard(change: Change, node: CanvasNode) {
  const prior = change.after.get(node.id)
  return !prior || change.replaced.has(node.id) || !geometryMatches(prior, node)
}
function edited(change: Change, placed?: CanvasNode) {
  if (placed) change.after.set(placed.id, placed)
  change.edit.undo = true
  change.at = Date.now()
}
const nodeMap = (nodes: CanvasNode[]) => new Map(nodes.map((node) => [node.id, node]))
const belowCards = (canvas?: Canvas) =>
  Math.max(80, ...(canvas?.nodes ?? []).map((node) => node.y + node.height + 24))
const key = (kind: Edit['kind'], id: string) => kind + '/' + id

function needsTerminal(op: Operation) {
  return (
    op === 'terminals.rename' ||
    op === 'terminals.close' ||
    op.startsWith('composer.') ||
    op.startsWith('recording.') ||
    op.startsWith('dashcam.') ||
    op === 'live.start' ||
    op === 'live.stop'
  )
}

const prerequisites: Partial<Record<Operation, Permission[]>> = {
  'composer.show': ['composer', 'terminals.read'],
  'composer.set': ['composer', 'terminals.take'],
  'composer.append': ['composer', 'terminals.take'],
  'composer.attach': ['composer', 'terminals.take', 'assets.read'],
  'terminals.close': ['terminals.take'],
  'canvases.layout': ['canvases.take'],
  'canvases.rename': ['canvases.take'],
  'canvases.add': ['canvases.take'],
  'canvases.remove': ['canvases.take'],
}
function permissionFor(op: Operation, manage = false): Permission {
  if (op.startsWith('devices.')) return 'devices.history'
  if (op.startsWith('composer.')) return 'composer'
  if (manage) {
    if (op === 'terminals.create') return 'terminals.manage'
    if (op === 'canvases.create') return 'canvases.manage'
    if (op === 'notes.create') return 'notes.manage'
  }
  return op
}

/** Only geometry and references are reversible here. Native windows and content have their own rights. */
export class WorkspaceAutomation {
  private readonly options
  private readonly store
  private readonly records
  private readonly changes = new Map<string, Change>()
  constructor(options: AutomationOptions) {
    this.options = options
    this.store = options.store
    this.records = this.store.automation
  }

  /** Removing and re-adding the same object is a new placement, even at identical coordinates. */
  unplaced(canvas: string, id: string) {
    const change = this.changes.get(key('canvas', canvas))
    if (change?.after.has(id)) change.replaced.add(id)
  }

  private publish() {
    this.records.edits = [...this.changes.values()].map((change) => change.edit)
    this.records.touched()
    this.store.publish()
  }
  private canvas(id: string) {
    const canvas = this.store.canvases.get(id)
    if (!canvas || isSystemCanvas(id)) throw missing()
    return {
      ...canvas,
      nodes: canvas.nodes.map((node) =>
        node.type === 'terminal' ? { ...node, ...this.store.canvases.windowSize(node.id) } : node,
      ),
    }
  }
  private change(
    session: AutomationSession,
    kind: Edit['kind'],
    id: string,
    active: boolean,
    nodes: CanvasNode[] = [],
  ) {
    const change = this.changes.get(key(kind, id))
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
        once:
          this.decision(session, kind === 'canvas' ? 'canvases.take' : 'notes.take', id) === 'ask',
      },
      replaced: new Set(),
      before: nodeMap(nodes),
      after: nodeMap(nodes),
      resized: new Map(),
      at: Date.now(),
    }
    this.changes.set(key(kind, id), next)
    return next
  }
  private held(session: AutomationSession, kind: Edit['kind'], id: string) {
    const change = this.changes.get(key(kind, id))
    if (!change?.edit.active) throw new Refused('automation-not-taken')
    if (change.edit.sessionId !== session.id) throw new Refused('automation-taken')
    return change
  }

  private release(change: Change) {
    const { edit } = change
    edit.active = false
    change.at = Date.now()
    if (!edit.undo) this.changes.delete(key(edit.kind, edit.id))
  }
  reconcile(sessions: Map<string, AutomationSession>) {
    let changed = false
    for (const change of this.changes.values()) {
      const { edit } = change
      if (!edit.active) continue
      const session = sessions.get(edit.sessionId)
      const decision =
        session &&
        this.decision(session, edit.kind === 'canvas' ? 'canvases.take' : 'notes.take', edit.id)
      if (decision === 'allow' || (decision === 'ask' && edit.once)) continue
      this.release(change)
      changed = true
    }
    if (changed) this.publish()
  }
  sweep() {
    const now = Date.now()
    const idle = this.store.settings().automation.takeoverIdleMinutes * 60000
    let changed = false
    for (const [id, change] of this.changes) {
      if (now - change.at < (change.edit.active ? idle : 120000)) continue
      if (change.edit.active) this.release(change)
      else this.changes.delete(id)
      changed = true
    }
    if (changed) this.publish()
  }
  stop(input: Pick<Edit, 'kind' | 'id' | 'sessionId' | 'undo'>, manual = false) {
    const { kind, id, sessionId, undo } = input
    const change = this.changes.get(key(kind, id))
    if (!change || change.edit.sessionId !== sessionId || (!change.edit.active && !undo)) return
    const wasActive = change.edit.active
    this.release(change)
    let restored = 0,
      skipped = 0
    try {
      if (undo) {
        if (kind === 'canvas') {
          const canvas = this.canvas(id)
          const current = nodeMap(canvas.nodes)
          const patches: LayoutUpdate[] = []
          let membership = false
          if (change.rename) {
            if (canvas.name === change.rename.after) {
              canvas.name = change.rename.before
              membership = true
              restored++
            } else skipped++
          }
          // Remove additions first so a replacement cannot mask a removed reference.
          for (const nodeId of new Set([...change.after.keys(), ...change.before.keys()])) {
            const before = change.before.get(nodeId),
              after = change.after.get(nodeId),
              now = current.get(nodeId)
            if (before && after && geometryMatches(before, after)) continue
            if (
              change.replaced.has(nodeId) ||
              (after ? !now || !geometryMatches(now, after) : !!now)
            ) {
              skipped++
              continue
            }
            if (before && after) {
              const patch: LayoutUpdate = { id: nodeId }
              for (const field of layoutFields)
                if (
                  before[field] !== after[field] &&
                  (before.type !== 'terminal' || field === 'x' || field === 'y')
                )
                  patch[field] = before[field]
              if (Object.keys(patch).length > 1) patches.push(patch)
            } else {
              if (before) {
                if (
                  (before.type === 'terminal' && !this.store.directory.find(before.id)) ||
                  (before.type === 'asset' && !this.store.assets.get(before.id)) ||
                  (before.type === 'note' && !this.store.canvases.note(before.id))
                ) {
                  skipped++
                  continue
                }
                current.set(nodeId, before)
              } else current.delete(nodeId)
              membership = true
            }
            restored++
          }
          if (membership)
            this.store.canvases.save(
              canvasSchema.parse({ ...canvas, nodes: [...current.values()] }),
            )
          if (patches.length) this.store.canvases.applyLayout(id, patches)
          let resized = false
          for (const { before, after } of change.resized.values()) {
            if (change.replaced.has(before.id) || !this.store.directory.find(before.id)) continue
            const size = this.store.canvases.windowSize(before.id)
            for (const field of ['width', 'height'] as const) {
              if (before[field] === after[field] || size[field] !== after[field]) continue
              this.store.canvases.setWindowSize(before.id, { [field]: before[field] })
              resized = true
            }
          }
          if (resized) this.store.publish(true)
        } else if (change.note) {
          if (this.store.canvases.note(id)?.content === change.note.after) {
            this.writeNote(id, change.note.before)
            restored++
          } else skipped++
        }
        this.changes.delete(key(kind, id))
      }
      const session = this.records.session(sessionId)
      if (manual && session) {
        if (
          wasActive &&
          this.decision(session, kind === 'canvas' ? 'canvases.take' : 'notes.take', id) === 'allow'
        )
          this.records.setRule(
            sessionId,
            kind === 'canvas' ? 'canvases.take' : 'notes.take',
            id,
            'ask',
          )
        this.records.log(session, undefined, {
          event: 'operation',
          operation: kind === 'canvas' ? 'canvases.release' : 'notes.release',
          label: this.records.objectName(id),
          objectId: id,
          result: undo ? 'undo' : 'revoked',
        })
      }
      return { restored, skipped }
    } finally {
      this.publish()
    }
  }

  decision(session: AutomationSession, operation: Permission, target: string) {
    if (isId('terminal', target) && this.records.terminalBlocked(session.id, target)) return 'deny'
    return effectiveDecision(
      session.preset,
      operation,
      this.records.rule(session.id, operation, target),
    )
  }

  async run(
    session: AutomationSession,
    operation: Operation,
    target: string,
    args: Record<string, unknown>,
    ctx: RequestContext,
  ) {
    const managed = args.manage === true
    if (managed && !operation.endsWith('.create')) throw invalid()
    if (
      [
        'canvases.create',
        'canvases.ls',
        'notes.ls',
        'topology',
        'presence',
        'devices.ls',
        'live.servers',
      ].includes(operation) &&
      target
    )
      throw invalid()
    if (operation === 'devices.show' || operation === 'devices.history')
      target = z.string().regex(idPattern('device')).parse(target)
    if (operation === 'canvases.add' || operation === 'canvases.remove') {
      const id = identifier.parse(args.card)
      const terminal = parseId('terminal', id),
        asset = parseId('asset', id),
        note = parseId('note', id)
      if (!terminal && !asset && !note) throw invalid()
      args = { ...args, terminal, asset, note, card: terminal ?? asset ?? note }
    }
    if (operation === 'notes.create')
      target = args.canvas === undefined ? '' : identifier.parse(args.canvas)
    const terminal = needsTerminal(operation) ? await ctx.resolve(target) : undefined
    if (terminal) target = terminal.target.terminalId
    const permission = permissionFor(operation, managed)
    let label = terminal
      ? [terminal.target.connection, terminal.target.window].join(' / ')
      : target || operation
    if (operation === 'canvases.create') label = nameSchema.parse({ name: args.name }).name
    if (operation.startsWith('canvases.') && target)
      label =
        operation === 'canvases.show' && isSystemCanvas(target) ? target : this.canvas(target).name
    if (
      operation.startsWith('notes.') &&
      operation !== 'notes.create' &&
      operation !== 'notes.ls'
    ) {
      target = noteNodeSchema.shape.id.parse(target)
      label = this.store.canvases.note(target)?.title || operation
    }
    if (operation === 'notes.create')
      label = (target && this.canvas(target).name) || String(args.name || operation)
    if (operation === 'composer.attach') label += ' / ' + identifier.parse(args.path)
    if (operation === 'live.start') {
      const server = identifier.parse(args.server)
      const stream = z
        .string()
        .regex(/^[0-9]+$/u)
        .optional()
        .parse(args.stream)
      const destination = this.options.live?.servers().find((item) => item.id === server)
      if (!destination?.authorized) throw new Refused('automation-unavailable')
      label += ' → ' + destination.url + ' / ' + (stream ?? 'new')
    }
    let alongside: string | undefined
    if (operation === 'terminals.create') {
      // A reference chooses a native group, never the permissions or layout of the new terminal.
      alongside = parseId('terminal', target)
      const reference = alongside ? this.store.directory.find(alongside) : undefined
      if (alongside && !reference) throw missing()
      const runtimeId = reference?.runtimeId ?? parseId('runtime', target)
      if (!runtimeId || (args.newSpace !== undefined) === !!alongside) throw invalid()
      const runtime = this.store.resolveRuntime(runtimeId)?.runtime
      if (!runtime) throw missing()
      const name = args.name === undefined ? '' : nameSchema.parse({ name: args.name }).name
      const space = reference
        ? this.store.directory.spaces(runtimeId).find((item) => item.id === reference.nativeSpaceId)
            ?.name
        : nameSchema.parse({ name: args.newSpace }).name
      label = [runtime.connectionName, runtime.name, space, name].filter(Boolean).join(' / ')
      target = runtimeId
    }
    let window = terminal?.target
    const audit = (result: string, objectId = target) => {
      this.records.log(session, window, {
        event: 'operation',
        operation: permission === 'composer' ? operation : permission,
        objectId: objectId || undefined,
        label: readableName(label),
        result,
      })
      this.publish()
    }
    const allow = async (op: Permission, id = target, subjectLabel = label, covered = false) => {
      const current = ctx.current()
      const policy = this.decision(current, op, id)
      if (policy === 'deny') throw new Refused('automation-forbidden')
      if (policy === 'allow' || (covered && !this.records.rule(current.id, op, id))) return false
      const subject =
        op === 'terminals.resize' ? ctx.target(id) : id === target ? window : undefined
      if (subject && op === 'terminals.resize')
        subjectLabel = [subject.connection, subject.window].join(' / ')
      const answer = await ctx.ask(op, id, subjectLabel, subject)
      if (answer === 'expired') throw new Refused('automation-timeout')
      if (answer === 'deny') throw new Refused('automation-denied')
      if (this.decision(ctx.current(), op, id) === 'deny') throw new Refused('automation-forbidden')
      return answer === 'once'
    }
    try {
      if (operation === 'capabilities') {
        return {
          preset: session.preset,
          permissions: permissions
            .filter((name) => !operations.includes(name as Operation))
            .map((name) => ({ name, decision: this.decision(session, name, '') })),
          operations: operations.map((name) => ({
            name,
            decision: this.decision(session, permissionFor(name), ''),
            requires: prerequisites[name],
          })),
          rules: this.records.rules(session.id),
        }
      }
      const kind =
        operation.startsWith('canvases.') || operation === 'notes.create' ? 'canvas' : 'note'
      const change = this.changes.get(key(kind, target))
      const undo = operation.endsWith('.undo')
      const release = operation.endsWith('.release')
      const mine = change?.edit.sessionId === session.id
      const held = mine && change.edit.active
      const covered =
        (mine && undo) ||
        (held &&
          [
            'canvases.layout',
            'canvases.show',
            'notes.read',
            'notes.edit',
            'notes.append',
            'notes.check',
          ].includes(operation))
      const scope = permission === 'devices.history' ? '' : target
      const current = ctx.current
      ctx = {
        ...ctx,
        current: () => {
          const now = current()
          if (
            this.decision(now, permission, scope) === 'deny' ||
            (terminal && !this.store.directory.find(target)) ||
            (managed && this.decision(now, operation, target) === 'deny')
          )
            throw new Refused('automation-forbidden')
          return now
        },
      }

      // Reject impossible requests before prompting. A person can also revoke control while we wait.
      const check = () => {
        session = ctx.current()
        const latest = this.changes.get(key(kind, target))
        if (undo && (!mine || !change.edit.undo || latest !== change)) throw conflict('undo')
        if (
          !release &&
          latest?.edit.active &&
          latest.edit.sessionId !== session.id &&
          !['notes.read', 'canvases.show'].includes(operation)
        )
          throw new Refused('automation-taken')
        if (!release && !undo && held && (change !== latest || !change.edit.active))
          throw new Refused('automation-not-taken')
        if (prerequisites[operation]?.includes('terminals.take')) {
          if (
            operation === 'terminals.close' &&
            this.records.sessions().some((s) => s.terminalId === target)
          )
            throw new Refused('automation-origin')
          const holder = this.records.takeover({ terminalId: target })
          if (!holder) throw new Refused('automation-not-taken')
          if (holder.sessionId !== session.id) throw new Refused('automation-taken')
        }
        if (
          prerequisites[operation]?.includes('canvases.take') ||
          (operation === 'notes.create' && target)
        )
          this.held(session, 'canvas', target)
        if (
          operation === 'canvases.add' &&
          this.store.canvases.get(target)?.nodes.some((node) => node.id === args.card)
        )
          throw conflict('duplicate')
        if (operation === 'notes.edit' || operation === 'notes.check') {
          const note = this.store.canvases.note(target)
          if (!note) throw missing()
          if (args.version !== version(note.content)) throw conflict()
          if (operation === 'notes.edit' && (args.find === undefined || args.find === note.content))
            this.held(session, 'note', target)
        }
      }
      check()
      if (operation === 'composer.show' && terminal) await ctx.read(terminal)
      if (
        operation === 'composer.attach' ||
        (operation === 'canvases.add' && args.asset !== undefined)
      ) {
        const id = identifier.parse(args.asset)
        await allow('assets.read', id, this.asset(session, id).name)
      }
      await allow(permission, scope, permission === 'devices.history' ? permission : label, covered)
      check()
      const run = async () => {
        if (operation === 'topology') {
          const listings = await ctx.listings()
          ctx.current()
          return {
            connections: this.store.list<Connection>('connection').map(({ id, name }) => ({
              id,
              name,
              runtimes: listings
                .filter((entry) => entry.runtime.connectionId === id)
                .map(({ snapshot: r }) => ({
                  id: r.id,
                  name: r.name,
                  runtime: r.runtime,
                  status: r.status,
                  spaces: r.spaces.map((space) => ({
                    name: space.name,
                    terminals: space.terminals.map((w) => ({
                      id: w.id,
                      name: w.name,
                      status: w.status,
                    })),
                  })),
                })),
            })),
          }
        }
        if (operation === 'presence' || operation.startsWith('devices.')) {
          const devices = this.store.presence
          // Preserve the order of visits without suggesting that an older card was the last one.
          const restricted = { restricted: true }
          const visible = (view: import('../shared/presence.ts').DeviceView) => {
            if (this.decision(session, 'canvases.show', view.canvas.id) === 'deny')
              return restricted
            const { card } = view
            if (!card) return view
            if (card.kind === 'asset') {
              try {
                this.asset(session, card.id)
              } catch (error) {
                if (error instanceof Refused) return restricted
                throw error
              }
            } else if (this.decision(session, `${card.kind}s.read`, card.id) === 'deny')
              return restricted
            return view
          }
          if (operation === 'presence')
            return {
              devices: devices
                .list()
                .filter((d) => d.views.length)
                .map(({ id, name, views }) => ({ id, name, views: views.map(visible) })),
            }
          const historyEnabled = this.store.settings().devices.historyHours > 0
          if (operation === 'devices.history') {
            const result = devices.history(
              target,
              z.number().int().positive().optional().parse(args.before),
              z.number().int().min(1).max(200).optional().parse(args.limit),
            )
            return { historyEnabled, ...result, items: result.items.map(visible) }
          }
          const list = devices.list().map(({ id, name, recent }) => ({
            id,
            name,
            recent: recent.map(visible),
          }))
          if (operation === 'devices.show') {
            const device = list.find((item) => item.id === target)
            if (!device) throw missing()
            return { historyEnabled, device }
          }
          return { historyEnabled, devices: list }
        }
        if (operation === 'canvases.ls')
          return {
            canvases: [
              ...systemCanvases.map((id) => ({ id, name: id, kind: id, editable: false })),
              ...this.store.canvases.list().map(({ id, name, nodes }) => ({
                id,
                name,
                kind: 'custom',
                editable: true,
                count: nodes.length,
              })),
            ],
          }
        if (operation === 'terminals.create') {
          const runtime = this.store.requireRuntime(target).runtime
          const name =
            args.name === undefined ? undefined : nameSchema.parse({ name: args.name }).name
          const reference = alongside ? this.store.directory.find(alongside) : undefined
          if (alongside && reference?.runtimeId !== target) throw missing()
          const { windowId, spaceId } = reference
            ? await runtimes.createWindow(
                runtime,
                reference.nativeSpaceId,
                name,
                reference.nativeTabId,
              )
            : await runtimes.createSpace(runtime, nameSchema.parse({ name: args.newSpace }).name)
          if (connectionKey(runtime) !== connectionKey(this.store.requireRuntime(target).runtime))
            throw missing()
          const id = this.store.directory.register(runtime.id, spaceId, windowId, name || '')
          if (!reference && name) await runtimes.renameWindow(runtime, spaceId, windowId, name)
          const snapshot = runtimes.topology(
            this.store,
            runtime,
            await this.options.snapshot(runtime),
          )
          const current = ctx.current()
          const created = snapshot.spaces.flatMap((s) => s.terminals).find((t) => t.id === id)
          if (!created) throw missing()
          window = ctx.target(id)
          if (!window) throw missing()
          if (
            managed &&
            this.decision(current, 'terminals.read', id) !== 'deny' &&
            this.decision(current, 'terminals.take', id) !== 'deny'
          )
            this.records.grant(session.id, window, 'take')
          return { id, name: created.name }
        }
        if (operation === 'canvases.create') {
          const { id, name } = this.store.canvases.save(canvasSchema.parse({ name: args.name }))
          return { id, name }
        }
        if (release || undo) {
          const result = this.stop({
            kind,
            id: target,
            sessionId: session.id,
            undo,
          })
          return result ?? { restored: 0, skipped: 0 }
        }
        if (operation.startsWith('canvases.'))
          return this.arrange(session, operation, target, args, ctx, allow)
        if (operation.startsWith('notes.')) return this.notes(session, operation, target, args)
        return this.terminal(session, operation, target, args, ctx, terminal)
      }
      const result = await run()
      if (operation.endsWith('.create') && 'id' in result && result.id) {
        if (managed && (operation === 'canvases.create' || operation === 'notes.create')) {
          const id = result.id
          const grants = managementRights[operation]
            .filter((op) => !this.records.rule(session.id, op, id))
            .map((operation) => ({ operation, decision: 'allow' as const }))
          if (grants.length) this.records.setRules(session.id, id, grants)
        }
        if ('name' in result) label = result.name || operation
        audit('ok', result.id)
      } else audit('ok')
      return result
    } catch (error) {
      if (this.records.session(session.id))
        audit(error instanceof Refused ? error.reason : 'failed')
      throw error
    }
  }

  private async arrange(
    session: AutomationSession,
    op: Operation,
    id: string,
    args: Record<string, unknown>,
    ctx: RequestContext,
    allow: (op: Permission, id: string) => Promise<boolean>,
  ) {
    if (op === 'canvases.show' && isSystemCanvas(id))
      return { canvas: { id, name: id, kind: id, editable: false } }
    const original = this.canvas(id)
    if (op === 'canvases.show') {
      const change = this.changes.get(key('canvas', id))
      const cards = original.nodes.map((node) => {
        const { id, type, x, y, width, height } = node
        const changed = change?.edit.active && changedCard(change, node)
        return {
          id,
          kind: type,
          name: this.records.objectName(id),
          x,
          y,
          width,
          height,
          ...(changed && { changed: true }),
        }
      })
      return { canvas: { id, name: original.name, cards } }
    }
    if (op === 'canvases.take') {
      this.change(session, 'canvas', id, true, original.nodes)
      return { id }
    }
    const taken = this.held(session, 'canvas', id)
    const verify = (node: CanvasNode | undefined) => {
      if (!node || changedCard(taken, node)) throw conflict('card')
      return node
    }
    if (op === 'canvases.rename') {
      const name = nameSchema.parse({ name: args.name }).name
      if (taken.rename && taken.rename.after !== original.name) throw conflict('rename')
      taken.rename = { before: taken.rename?.before ?? original.name, after: name }
      edited(taken)
      this.store.canvases.save({ ...original, name })
      return { id, name }
    }
    const affected: string[] = []
    if (op === 'canvases.layout') {
      const { nodes } = layoutSchema.parse({ nodes: args.cards })
      const before = nodeMap(original.nodes)
      const resizing = new Map<string, boolean>()
      for (const patch of nodes) {
        const node = verify(before.get(patch.id))
        if (node.type === 'terminal' && (patch.width !== undefined || patch.height !== undefined)) {
          const term = node.id
          resizing.set(term, await allow('terminals.resize', term))
        }
      }
      if (!taken.edit.active) throw new Refused('automation-not-taken')
      // An earlier window's grant can change while a later one waits for approval.
      const rights = ctx.current()
      for (const [term, once] of resizing) {
        const policy = this.decision(rights, 'terminals.resize', term)
        if (!this.store.directory.find(term) || policy === 'deny' || (policy === 'ask' && !once))
          throw new Refused('automation-forbidden')
      }
      const current = nodeMap(this.canvas(id).nodes)
      for (const patch of nodes) {
        verify(current.get(patch.id))
        affected.push(patch.id)
      }
      this.store.canvases.applyLayout(id, nodes)
      const updated = nodeMap(this.canvas(id).nodes)
      for (const card of affected) {
        const node = updated.get(card)!
        taken.after.set(node.id, node)
        const previous = current.get(node.id)
        if (
          node.type !== 'terminal' ||
          previous?.type !== 'terminal' ||
          (node.width === previous.width && node.height === previous.height)
        )
          continue
        const first = taken.resized.get(node.id)
        taken.resized.set(node.id, { before: first?.before ?? previous, after: node })
      }
    } else if (op === 'canvases.add') {
      const coords = { x: args.x ?? 80, y: args.y ?? belowCards(original) }
      let node: CanvasNode
      if (args.terminal) {
        const id = identifier.parse(args.terminal)
        if (!this.store.directory.find(id)) throw missing()
        node = { id, type: 'terminal', ...this.store.canvases.windowSize(id), x: 0, y: 0 }
      } else if (args.asset) {
        const asset = this.asset(session, args.asset)
        node = { id: asset.id, type: 'asset', ...assetCardSize, x: 0, y: 0 }
      } else {
        const note = this.store.canvases.note(identifier.parse(args.note))
        if (!note) throw missing()
        node = { id: note.id, ...defaultNoteLayout }
      }
      const next = canvasSchema.parse({
        ...original,
        nodes: [...original.nodes, { ...node, ...coords }],
      })
      this.store.canvases.save(next)
      edited(taken, next.nodes.at(-1)!)
      return { id, affected: [node.id] }
    } else if (op === 'canvases.remove') {
      const node = verify(original.nodes.find((item) => item.id === args.card))
      this.store.canvases.save({
        ...original,
        nodes: original.nodes.filter((item) => item !== node),
      })
      taken.after.delete(node.id)
      affected.push(node.id)
    } else throw invalid()
    edited(taken)
    return { id, affected }
  }

  private asset(session: AutomationSession, id: unknown) {
    const assetId = identifier.parse(id)
    if (this.decision(session, 'assets.read', assetId) === 'deny')
      throw new Refused('automation-forbidden')
    const asset = this.store.assets.get(assetId)
    const connection = this.store.get<Connection>('connection', session.connectionId)
    if (
      !asset ||
      !connection ||
      !assetInScope(cliSettingsOf(this.store, connection).assets, connection, asset, this.store)
    )
      throw missing()
    return asset
  }

  private async terminal(
    session: AutomationSession,
    op: Operation,
    id: string,
    args: Record<string, unknown>,
    ctx: RequestContext,
    terminal?: Resolved,
  ) {
    const { recordings, live } = this.options
    if (op === 'live.servers') return { servers: live?.servers() ?? [] }
    if (!terminal) throw invalid()
    const { connection } = terminal
    ctx.current()
    const { nativeSpaceId, nativeTabId } = this.store.directory.require(id)
    const target = { terminalId: id }
    if (op === 'terminals.close') {
      await runtimes.closeWindow(connection, nativeSpaceId, nativeTabId)
      this.store.directory.remove(id)
      return { closed: true }
    }
    if (op === 'terminals.rename') {
      const name = nameSchema.parse({ name: args.name }).name
      await runtimes.renameWindow(connection, nativeSpaceId, nativeTabId, name)
      return { id, name }
    }
    if (op.startsWith('composer.')) {
      const owner = target
      const draft = this.store.contents.currentComposer(owner)
      if (op === 'composer.show') {
        // Attachments kept only for the browser's undo history aren't part of this draft.
        const present = new Set(draft.content.matchAll(attachmentTokens).map(([, id]) => id))
        return {
          draft: draft.id,
          content: draft.content,
          sections: sectionBreaks(draft.content).length + 1,
          version: draft.version,
          attachments: draft.attachments
            .filter(({ id }) => present.has(id))
            .map(({ id, filename, size }) => ({ id, filename, size })),
        }
      }
      this.records.active(session, target)
      // A cleared draft can be recreated at version 1. Compare both parts of its identity.
      if (op !== 'composer.append' && (draft.version !== args.version || draft.id !== args.draft))
        throw conflict()
      if (op === 'composer.attach') {
        const offsets = [
          0,
          ...sectionBreaks(draft.content).map((m) => m.index + divider.length + 1),
        ]
        const index =
          args.section === undefined
            ? offsets.length
            : z.coerce.number().int().positive().parse(args.section)
        const offset = offsets[index - 1]
        if (offset === undefined || offset > draft.content.length) throw invalid()
        const section = sectionAt(draft.content, offset)
        const file = this.asset(session, args.asset).files.find((item) => item.path === args.path)
        if (!file) throw missing()
        if (draft.content.length + 38 > 200000) throw invalid()
        const [attachment] =
          this.store.contents.referenceComposerFiles(owner, [
            { hash: file.current.hash, filename: file.path.split('/').at(-1)! },
          ]) ?? []
        if (!attachment) throw missing()
        const content =
          draft.content.slice(0, section.end) +
          attachmentToken(attachment.id) +
          draft.content.slice(section.end)
        const view = this.store.contents.updateComposer(owner, content)
        return { draft: view.id, version: view.version, section: index }
      }
      const text = z.string().parse(args.text)
      const content =
        op === 'composer.append' && draft.content
          ? draft.content + '\n' + divider + '\n' + text
          : text
      const view = this.store.contents.updateComposer(
        owner,
        composerSchema.parse({ content }).content,
      )
      return { draft: view.id, version: view.version }
    }
    const recording = recordings?.current?.(id)
    if (op === 'recording.status') return { recording, live: live?.current(id) }
    if (op === 'live.start' && live) {
      if (recording) throw conflict()
      const server = identifier.parse(args.server)
      const stream = z
        .string()
        .regex(/^[0-9]+$/u)
        .optional()
        .parse(args.stream)
      return { live: await live.start(id, server, stream) }
    }
    if (op === 'live.stop' && live) return { result: await live.stop(id) }
    const mode = op.startsWith('dashcam.') ? 'dashcam' : 'normal'
    if ((op === 'recording.start' || op === 'dashcam.start') && recordings?.start) {
      if (live?.current(id)) throw conflict()
      await recordings.start(id, mode, false)
      return { mode }
    }
    if (op === 'dashcam.save' && recordings?.clip) return { result: await recordings.clip(id) }
    if ((op === 'recording.stop' || op === 'dashcam.stop') && recordings?.stop) {
      if (recording?.mode !== mode) throw conflict()
      return { result: await recordings.stop(id) }
    }
    throw new Refused('automation-unavailable')
  }

  private writeNote(id: string, content: string) {
    const note = this.store.canvases.note(id)
    if (!note) throw missing()
    this.store.canvases.saveNote({ ...note, ...notePatchSchema.parse({ content }) })
  }
  private notes(
    session: AutomationSession,
    op: Operation,
    id: string,
    args: Record<string, unknown>,
  ) {
    if (op === 'notes.ls')
      return {
        notes: this.store.canvases.notes().map(({ id, title, color }) => ({
          id,
          name: title,
          color,
        })),
      }
    if (op === 'notes.create') {
      const canvas = id ? this.canvas(id) : undefined
      const note = noteNodeSchema.parse({
        id: newId('note', randomBytes(12)),
        ...defaultNoteLayout,
        title: args.name,
        content: args.text,
        y: belowCards(canvas),
      })
      if (canvas) {
        const current = this.held(session, 'canvas', id)
        const result = this.store.canvases.createNoteCard(canvas, note)
        edited(current, result.nodes.at(-1)!)
      } else this.store.canvases.saveNote(note)
      return { id: note.id, name: note.title, version: version(note.content) }
    }
    const note = this.store.canvases.note(id)
    if (!note) throw missing()
    const before = note.content
    if (op === 'notes.read')
      return {
        id,
        name: note.title,
        content: before,
        version: version(before),
        attachments: this.store.contents
          .attachments(id)
          .map(({ id, filename, size }) => ({ id, filename, size })),
      }
    if (op === 'notes.take') {
      this.change(session, 'note', id, true)
      return { id }
    }
    let after: string
    if (op === 'notes.append') {
      after =
        (before && !before.endsWith('\n') ? before + '\n' : before) +
        z.string().min(1).parse(args.text)
    } else if (op === 'notes.check') {
      const line = z.number().int().positive().parse(args.line) - 1
      const checked = z.boolean().parse(args.checked)
      const lines = before.split('\n')
      const markdown = markdownLines()
      if (
        !/^- \[[ xX]\] /u.test(lines[line] ?? '') ||
        !lines
          .slice(0, line + 1)
          .map(markdown)
          .at(-1)
      )
        throw conflict('todo')
      lines[line] = (checked ? '- [x] ' : '- [ ] ') + lines[line]!.slice(6)
      after = lines.join('\n')
    } else if (op === 'notes.edit') {
      const text = z.string().parse(args.text)
      if (args.find !== undefined) {
        const find = z.string().min(1).parse(args.find)
        const index = before.indexOf(find)
        if (index < 0) throw conflict('no-match')
        if (before.lastIndexOf(find) !== index) throw conflict('ambiguous')
        after = before.replace(find, () => text)
      } else after = text
    } else throw invalid()
    if (before !== after) {
      const change = this.change(session, 'note', id, false)
      this.writeNote(id, after)
      change.note = { before: change.note?.before ?? before, after }
      edited(change)
    }
    return { id, version: version(after) }
  }
}
