import { z } from 'zod'
import { readableName, type AutomationAnswer } from '../../shared/automation.ts'
import {
  permissions,
  operations,
  type Operation,
  type Permission,
} from '../../shared/operations.ts'
import { attachmentToken, attachmentTokens } from '../../shared/attachment.ts'
import { divider, sectionAt, sectionBreaks } from '../../shared/sections.ts'
import { assetInScope, cliSettingsOf } from '../cli-permissions.ts'
import { type Edits } from './edits.ts'
import { runOperation } from './gate.ts'
import { specs } from './operations/index.ts'
import type { AutomationSession } from './records.ts'
import { conflict, invalid, missing, Refused } from './refused.ts'
import type { AutomationOptions } from './service.ts'
import type { Resolved, Targets } from './targets.ts'
import { parseId } from '../../shared/ids.ts'
import { connectionKey, type Connection } from '../model.ts'
import { composerSchema, nameSchema } from '../routes/schemas.ts'
import * as runtimes from '../runtimes.ts'

interface RequestContext {
  current(): AutomationSession
  read(window: Resolved): Promise<void>
  ask(
    operation: Permission,
    target: string,
    label: string,
    window?: Resolved['target'],
  ): Promise<AutomationAnswer>
}

const identifier = z.string().min(1).max(300)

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

export class WorkspaceAutomation {
  private readonly options
  private readonly targets
  private readonly store
  private readonly records
  private readonly edits
  constructor(options: AutomationOptions, targets: Targets, edits: Edits) {
    this.options = options
    this.targets = targets
    this.store = options.store
    this.records = this.store.automation
    this.edits = edits
  }

  async run(
    session: AutomationSession,
    operation: Operation,
    target: string,
    args: Record<string, unknown>,
    ctx: RequestContext,
  ) {
    const { store, records, edits, targets } = this
    const { recordings, live } = this.options
    const spec = specs[operation]
    if (spec)
      return runOperation(
        spec,
        { store, records, edits, targets, recordings, live },
        ctx,
        operation,
        target,
        args,
      )
    const managed = args.manage === true
    if (managed && !operation.endsWith('.create')) throw invalid()
    if (operation === 'live.servers' && target) throw invalid()
    const terminal = needsTerminal(operation) ? await this.targets.resolve(target) : undefined
    if (terminal) target = terminal.target.terminalId
    const permission = permissionFor(operation, managed)
    let label = terminal
      ? [terminal.target.connection, terminal.target.window].join(' / ')
      : target || operation
    if (operation === 'composer.attach') label += ' / ' + identifier.parse(args.path)
    if (operation === 'live.start') {
      const server = identifier.parse(args.server)
      const stream = z
        .string()
        .regex(/^[0-9]+$/u)
        .optional()
        .parse(args.stream)
      const destination = this.options.live.servers().find((item) => item.id === server)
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
      this.records.log.event(session.id, window, {
        event: 'operation',
        operation: permission === 'composer' ? operation : permission,
        objectId: objectId || undefined,
        label: readableName(label),
        result,
      })
      this.edits.publish()
    }
    const allow = async (op: Permission, id = target, subjectLabel = label) => {
      const current = ctx.current()
      const policy = this.records.decision(current, op, id)
      if (policy === 'deny') throw new Refused('automation-forbidden')
      if (policy === 'allow') return false
      const subject = id === target ? window : undefined
      const answer = await ctx.ask(op, id, subjectLabel, subject)
      if (answer === 'expired') throw new Refused('automation-timeout')
      if (answer === 'deny') throw new Refused('automation-denied')
      if (this.records.decision(ctx.current(), op, id) === 'deny')
        throw new Refused('automation-forbidden')
      return answer === 'once'
    }
    try {
      if (operation === 'capabilities') {
        return {
          preset: session.preset,
          permissions: permissions
            .filter((name) => !operations.includes(name as Operation))
            .map((name) => ({ name, decision: this.records.decision(session, name, '') })),
          operations: operations.map((name) => ({
            name,
            decision: this.records.decision(session, permissionFor(name), ''),
            requires: prerequisites[name],
          })),
          rules: this.records.rules(session.id),
        }
      }
      const current = ctx.current
      ctx = {
        ...ctx,
        current: () => {
          const now = current()
          if (
            this.records.decision(now, permission, target) === 'deny' ||
            (terminal && !this.store.directory.find(target)) ||
            (managed && this.records.decision(now, operation, target) === 'deny')
          )
            throw new Refused('automation-forbidden')
          return now
        },
      }

      // Reject impossible requests before prompting. A person can also revoke control while we wait.
      const check = () => {
        session = ctx.current()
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
      }
      check()
      if (operation === 'composer.show' && terminal) await ctx.read(terminal)
      if (operation === 'composer.attach') {
        const id = identifier.parse(args.asset)
        await allow('assets.read', id, this.asset(session, id).name)
      }
      await allow(permission)
      check()
      const run = async () => {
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
          const snapshot = await this.targets.read(runtime)
          const current = ctx.current()
          const created = snapshot.spaces.flatMap((s) => s.terminals).find((t) => t.id === id)
          if (!created) throw missing()
          window = this.targets.names(id)
          if (!window) throw missing()
          if (
            managed &&
            this.records.decision(current, 'terminals.read', id) !== 'deny' &&
            this.records.decision(current, 'terminals.take', id) !== 'deny'
          )
            this.records.grant(session.id, window, 'take')
          return { id, name: created.name }
        }
        return this.terminal(session, operation, target, args, ctx, terminal)
      }
      const result = await run()
      if (operation.endsWith('.create') && 'id' in result && result.id) {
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

  private asset(session: AutomationSession, id: unknown) {
    const assetId = identifier.parse(id)
    if (this.records.decision(session, 'assets.read', assetId) === 'deny')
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
    if (op === 'live.servers') return { servers: live.servers() }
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
    const recording = recordings.current(id)
    if (op === 'recording.status') return { recording, live: live.current(id) }
    if (op === 'live.start') {
      if (recording) throw conflict()
      const server = identifier.parse(args.server)
      const stream = z
        .string()
        .regex(/^[0-9]+$/u)
        .optional()
        .parse(args.stream)
      return { live: await live.start(id, server, stream) }
    }
    if (op === 'live.stop') return { result: await live.stop(id) }
    const mode = op.startsWith('dashcam.') ? 'dashcam' : 'normal'
    if (op === 'recording.start' || op === 'dashcam.start') {
      if (live.current(id)) throw conflict()
      await recordings.start(id, mode, false)
      return { mode }
    }
    if (op === 'dashcam.save') return { result: await recordings.clip(id) }
    if (op === 'recording.stop' || op === 'dashcam.stop') {
      if (recording?.mode !== mode) throw conflict()
      return { result: await recordings.stop(id) }
    }
    throw invalid()
  }
}
