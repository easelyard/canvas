// `canvas automation`: a session a terminal starts, through which it reads and drives other
// terminals. Every request is decided here, on the server: reads need the session's preset, a
// grant or a person's answer; input needs a takeover of the window, which locks every browser's
// input to it and refuses every other session's; a window a person keeps refuses takeovers.
import { setTimeout as sleep } from 'node:timers/promises'
import type { Duplex } from 'node:stream'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import {
  readableName,
  type AutomationAccess,
  type AutomationAnswer,
  type AutomationEvent,
  type AutomationLogTarget,
  type AutomationReleaseReason,
  type AutomationTakeover,
  type AutomationPreset,
  type AutomationWindowState,
} from '../../shared/automation.ts'
import type { Refusal, SessionStatus } from '../../shared/doctor.ts'
import { idPattern, parseId, isId, type TerminalRef } from '../../shared/ids.ts'
import { resolveCli } from '../../shared/settings.ts'
import { abortable } from '../abortable.ts'
import { ConnectionOffline } from '../connect.ts'
import { cliSettingsOf } from '../cli-permissions.ts'
import { validateInboxFile, writeInboxFile } from '../inbox.ts'
import { byteReader, endWith, jsonLine } from '../lines.ts'
import { sessionName, type AutomationRecords, type AutomationSession } from './records.ts'
import { CoreRpcError } from '../core/rpc.ts'
import { HerdrApiError } from '../herdr/api.ts'
import {
  DEFAULT_WAIT_SECONDS,
  type RuntimeListing,
  type RuntimeSnapshot,
  type TerminalControl,
  type WaitOutcome,
} from '../runtime.ts'
import { topology } from '../runtimes.ts'
import { LayoutConflict, connectionKey, type RuntimeConnection, type Connection } from '../model.ts'
import type { Store } from '../state.ts'
import type { FollowListener, Following } from '../runtime-follow.ts'
import type { TerminalManager } from '../terminals.ts'
import { operations, type Permission, type Decision, type Edit } from '../../shared/operations.ts'
import { Edits } from './edits.ts'
import { Prompts } from './prompts.ts'
import { Refused, invalid, missing } from './refused.ts'
import { Targets, terminalRef, type Resolved } from './targets.ts'
import { sessionPage, sessionView } from './views.ts'
import type { Workspace } from './operations/spec.ts'
import { runOperation } from './workspace.ts'
import type { RecordingService } from '../recording.ts'

/** What a window's recording marks when its takeover ends, by why it ended. */
const releaseMarks: Record<AutomationReleaseReason, (name: string) => string> = {
  release: (name) => `released by ${name}`,
  idle: (name) => `released by ${name}, idle`,
  ended: (name) => `released as ${name} ended`,
  closed: (name) => `released by ${name} as the window closed`,
  revoked: (name) => `taken back from ${name}`,
  lost: (name) => `released by ${name} as Canvas lost the connection`,
  rights: (name) => `released by ${name}, its rights changed`,
}
/** A window no session holds and people do not keep. */
const nothingShown: AutomationWindowState = {
  type: 'automation',
  takeover: null,
  exclusive: false,
}

/** How often a quiet wait reads the screen; any change restarts its quiet period. */
const QUIET_POLL_MS = 250

/**
 * Wait until the screen has been unchanged for `quiet` seconds: how an agent waits for a TUI
 * program, whose screen is the only reliable sign that its turn is done. A screen is what a read
 * returns, control codes already stripped; any change restarts the period, and `timeout` bounds
 * the whole wait.
 */
async function waitForQuiet(
  control: TerminalControl,
  connection: RuntimeConnection,
  terminal: string,
  quiet: number,
  timeout: number | undefined,
  signal: AbortSignal,
): Promise<WaitOutcome> {
  const deadline = Date.now() + (timeout ?? DEFAULT_WAIT_SECONDS) * 1000
  const screen = async () => (await control.read(connection, terminal, undefined, signal)).text
  let text = await screen()
  let changedAt = Date.now()
  for (;;) {
    const left = quiet * 1000 - (Date.now() - changedAt)
    if (left <= 0) return { ended: true, reason: 'quiet' }
    const pause = Math.min(QUIET_POLL_MS, left, deadline - Date.now())
    if (pause <= 0) return { ended: false, reason: 'timeout' }
    await sleep(pause, undefined, { signal })
    const next = await screen()
    if (next !== text) {
      text = next
      changedAt = Date.now()
    }
  }
}

/** What a CLI request may ask; the frame (secret, socket, pane) is checked before this. */
const requestSchema = z.object({
  action: z.enum([
    'start',
    'end',
    'status',
    'ls',
    'read',
    'wait',
    'take',
    'release',
    'send',
    'keys',
    'interrupt',
    'workspace',
  ]),
  operation: z.enum(operations).optional(),
  args: z.record(z.string(), z.unknown()).optional(),
  session: z.string().regex(idPattern('session')).optional(),
  name: z.string().max(200).optional(),
  target: z.string().min(1).max(1000).optional(),
  lines: z.number().int().min(0).max(100_000).optional(),
  timeout: z.number().finite().min(0).max(86_400).optional(),
  output: z.string().min(1).max(4096).optional(),
  quiet: z.number().finite().positive().max(86_400).optional(),
  // The CLI reads one line of at most 16 KiB, which bounds it.
  text: z.string().optional(),
  keys: z.array(z.string().min(1).max(64)).min(1).max(256).optional(),
  wait: z.boolean().optional(),
  force: z.boolean().optional(),
})
type Request = z.infer<typeof requestSchema>
/** An upload: files from a controller to a terminal it holds, or from that terminal back. */
const inboxFileSchema = z.object({ name: z.string(), size: z.number().int().nonnegative() })
const uploadSchema = requestSchema
  .pick({ target: true, session: true })
  .extend({ files: z.array(inboxFileSchema).min(1).max(64) })
const targetActions = new Set<Request['action']>([
  'read',
  'wait',
  'take',
  'release',
  'send',
  'keys',
  'interrupt',
])

export interface AutomationOptions {
  store: Store
  snapshot(connection: RuntimeConnection): Promise<RuntimeSnapshot>
  control(connection: RuntimeConnection): TerminalControl
  /** Where a window's automation reaches its viewers, as its other window state does. */
  terminals: Pick<TerminalManager, 'windowState' | 'publish' | 'announce' | 'expanded'>
  /** A window's recording marks who took it over and how it was let go. */
  recordings: Workspace['recordings'] & Pick<RecordingService, 'mark'>
  live: Workspace['live']
  /** Follows a connection's listing, as the browsers' watches do (followTopology). */
  follow(connection: RuntimeConnection, listener: FollowListener<RuntimeListing>): Following
  /** How often idle sessions and takeovers are looked for. */
  sweepMs?: number
}

/**
 * A request a session is making now. It is cancelled when its session ends; input not yet written
 * when the session no longer holds its window, which a person taking it back does; and reading,
 * which is a read or a wait or what a send does once written, when the session may no longer read.
 */
interface InFlight {
  sessionId: string
  /** The window it reads, by the session's rights; none until those are checked. */
  reads?: TerminalRef
  /** A person allowed this one read when asked: no later change of rights takes it back. */
  allowedOnce?: boolean
  /** The window its input goes to, which the session must hold until it is written. */
  input?: TerminalRef
  /** Its input went to the runtime: what follows may not stop it being typed. */
  sent?: boolean
  /** An Asset transfer running under this session's rights. */
  asset?: { operation: Permission; target: string; once: boolean }
  abort: AbortController
  why?: 'ended' | 'released' | 'unauthorized'
  /** Why its window's takeover ended, when that stopped its input. */
  released?: AutomationReleaseReason
}

export class AutomationService implements Disposable {
  private readonly inFlight = new Set<InFlight>()
  private shown = new Map<string, AutomationWindowState>()
  private reconciling = false
  private reconcilePending = false
  private readonly sweeper: ReturnType<typeof setInterval>
  private readonly records: AutomationRecords
  private readonly store: Store
  /** Runtimes followed for originating sessions, grants and takeovers. */
  private readonly followed = new Map<string, { key: string; following: Following }>()

  private readonly options
  private readonly prompts: Prompts
  private readonly targets: Targets
  private readonly edits: Edits
  private readonly workspace: Workspace

  constructor(options: AutomationOptions) {
    this.options = options
    this.store = options.store
    this.records = options.store.automation
    this.prompts = new Prompts(options.store)
    this.targets = new Targets(options.store, options.snapshot)
    this.edits = new Edits(options.store)
    const { store, recordings, live } = options
    this.workspace = {
      store,
      records: this.records,
      edits: this.edits,
      targets: this.targets,
      recordings,
      live,
    }
    this.records.live = {
      prompts: () => this.prompts.list(),
      edits: () => this.edits.list(),
      busy: (id) =>
        this.inFlight.values().some((request) => request.sessionId === id) ||
        this.prompts.waiting(id),
    }
    this.sweeper = setInterval(() => this.sweep(), options.sweepMs ?? 60_000)
    this.sweeper.unref()
    options.terminals.windowState({
      message: (id) => this.windowState(id),
      locksInput: (id) => this.locked(id),
    })
    // Control cannot outlive its watch. The directory and people's locks persist.
    for (const runtimeId of this.records.referenced()) this.records.loseRuntime(runtimeId)
    this.store.on('unplace', this.unplaced)
    this.store.on('change', this.reconcile)
    this.reconcile()
    this.sweep()
  }

  /** Whether a session holds the window: every browser may only read it. */
  locked(terminalId: string): boolean {
    return !!this.shown.get(terminalId)?.takeover
  }
  /** The window's automation, as every viewer of it holds it. */
  windowState(terminalId: string): AutomationWindowState {
    return this.shown.get(terminalId) ?? nothingShown
  }

  // What a person does in a browser.
  sessions(query: { size: number; page?: number }) {
    return sessionPage(this.records, query)
  }
  sessionView(id: string) {
    return sessionView(this.records, id)
  }
  setPreset(sessionId: string, preset: AutomationPreset): boolean {
    return this.records.setPreset(sessionId, preset)
  }
  setRules(
    id: string,
    target: string,
    rules: Array<{ operation: Permission; decision: Decision | null }>,
  ) {
    if (!isId('terminal', target)) return this.records.setRules(id, target, rules)
    const terminal = this.targets.names(target)
    return !!terminal && this.records.setRules(id, target, rules, terminal)
  }
  stopEdit(edit: Pick<Edit, 'kind' | 'id' | 'sessionId' | 'undo'>) {
    return this.edits.stop(edit, true)
  }
  /** Ends a session at once; its takeovers end with it. */
  revoke(sessionId: string): boolean {
    return this.records.end((session) => session.id === sessionId, 'revoked')
  }
  /** Forgets a session the page keeps as history, with its timeline. */
  forget(sessionId: string): boolean {
    return this.records.forget(sessionId)
  }
  /** Forgets every session the page keeps as history, with its timeline. */
  forgetHistory(): number {
    return this.records.forgetHistory()
  }
  /**
   * What a session may do on a window, set by a person from the session's page: nothing, reading
   * it, or taking it over. The session did not have to ask first; a take grant reads too.
   */
  setGrant(sessionId: string, window: TerminalRef, access: AutomationAccess | 'deny' | null) {
    const target = this.targets.names(window.terminalId)
    return !!target && this.records.setTerminalAccess(sessionId, target, access)
  }
  /** Keeps the window for people (收回 enters this too): a takeover of it ends at once. */
  setExclusive(window: TerminalRef, on: boolean) {
    if (!this.store.directory.find(window.terminalId)) return false
    this.records.setExclusive(window, on)
    return true
  }
  answer(id: string, answer: AutomationAnswer): boolean {
    return this.prompts.answer(id, answer)
  }

  /** A terminal's text for the API, which reads without a session. */
  async terminalText(terminalId: string, lines: number | undefined, signal: AbortSignal) {
    const { connection, address } = await this.targets.resolve(terminalId)
    return this.options.control(connection).read(connection, address, lines, signal)
  }

  /** Idle sessions end, idle takeovers are released, and the log keeps within its limits. */
  sweep() {
    const settings = this.store.settings().automation
    // A session at work now is not idle, however long its request takes; a takeover is idle from
    // its last input, so only input not yet written keeps it, never a wait.
    for (const request of this.inFlight) {
      const session = this.records.session(request.sessionId)
      if (session) this.records.active(session, request.sent ? undefined : request.input)
    }
    const idleBefore = Date.now() - settings.sessionIdleHours * 3_600_000
    this.records.end((session) => session.activeAt <= idleBefore, 'idle')
    this.records.releaseAll(
      this.records.idleTakeovers(settings.takeoverIdleMinutes * 60_000),
      'idle',
    )
    this.edits.sweep()
    this.records.log.prune()
  }

  private readonly unplaced = (canvas: string, id: string) => this.edits.unplaced(canvas, id)

  /**
   * After every change, the one place that follows it: a session whose connection may no longer
   * automate ends; a prompt or request of a session that ended is cancelled, and so is input
   * whose session no longer holds its window; and when the held windows changed, every browser
   * is told whether it may type.
   */
  private readonly reconcile = () => {
    if (this.reconciling) {
      this.reconcilePending = true
      return
    }
    this.reconciling = true
    try {
      do {
        this.reconcilePending = false
        const defaults = this.store.settings().cli
        const connections = new Map(
          this.store
            .list<Connection>('connection')
            .map((connection) => [connection.id, connection]),
        )
        const sessions = new Map(this.records.sessions().map((session) => [session.id, session]))
        const disabled = new Set(
          [...sessions.values()]
            .filter((session) => {
              const connection = connections.get(session.connectionId)
              return !connection || !resolveCli(connection.cli, defaults).automation
            })
            .map((session) => session.id),
        )
        // Ending or releasing publishes a change, which schedules another pass with them gone.
        if (disabled.size) {
          this.records.end((session) => disabled.has(session.id), 'disabled')
          continue
        }
        // What grants power fails closed: a takeover the session's rights no longer cover goes,
        // unless a person allowed that one take.
        this.edits.reconcile(sessions)
        const takeovers = this.records.takeovers()
        const uncovered = takeovers.filter((item) => {
          const session = sessions.get(item.sessionId)
          if (!session) return false
          if (sessions.values().some((origin) => origin.terminalId === item.terminalId)) return true
          const decision = this.records.decision(session, 'terminals.take', item.terminalId)
          return item.once ? decision === 'deny' : decision !== 'allow'
        })
        if (this.records.releaseAll(uncovered, 'rights')) continue
        this.prompts.settleWhere((prompt, target) => {
          const session = sessions.get(prompt.sessionId)
          return (
            !session ||
            (!!target && !this.store.directory.find(target.terminalId)) ||
            (prompt.operation
              ? this.records.decision(session, prompt.operation, prompt.scope)
              : this.records.decision(
                  session,
                  prompt.access === 'read' ? 'terminals.read' : 'terminals.take',
                  prompt.terminalId,
                )) === 'deny'
          )
        }, 'deny')
        // Why takeovers ended since the last change: a window closed, a session let it go or went
        // idle or ended, or a person took it back. Input waiting for one, and its recording, say so.
        const released = this.records.releasedSince()
        for (const request of this.inFlight)
          this.reconcileRequest(request, sessions.get(request.sessionId), released)
        this.show(takeovers, released)
        this.follow()
      } while (this.reconcilePending)
    } finally {
      this.reconciling = false
    }
  }

  private reconcileRequest(
    request: InFlight,
    session: AutomationSession | undefined,
    released: ReadonlyMap<string, AutomationReleaseReason>,
  ) {
    if (request.why) return
    if (!session) request.why = 'ended'
    else if (request.input && !request.sent && !this.holds(session, request.input)) {
      request.why = 'released'
      request.released = released.get(request.input.terminalId)
    } else if (
      request.reads &&
      (!this.store.directory.find(request.reads.terminalId) ||
        (!request.allowedOnce && !this.mayRead(session, request.reads)))
    )
      request.why = 'unauthorized'
    else if (request.asset) {
      const decision = this.records.decision(session, request.asset.operation, request.asset.target)
      if (decision !== 'allow' && !(decision === 'ask' && request.asset.once))
        request.why = 'unauthorized'
    }
    if (request.why) request.abort.abort()
  }

  /** Shared with the browser watch, but remains live while a session holds rights. */
  private follow() {
    const wanted = new Map<string, RuntimeConnection>()
    for (const id of this.records.referenced()) {
      const resolved = this.store.resolveRuntime(id)
      if (resolved) wanted.set(id, resolved.runtime)
    }
    for (const [id, entry] of this.followed) {
      const connection = wanted.get(id)
      if (connection && connectionKey(connection) === entry.key) continue
      this.followed.delete(id)
      entry.following[Symbol.dispose]()
    }
    for (const [id, connection] of wanted) {
      if (this.followed.has(id)) continue
      // A watch broken before this one joined it is told at once: that break is older than the
      // records it would end, which were made since, or at Canvas's start, already ended.
      let joining = true
      const following = this.options.follow(connection, {
        snapshot: (listing, read) =>
          topology(this.store, connection, {
            id: connection.id,
            runtime: connection.runtime,
            name: connection.name,
            status: 'online',
            readAt: read.at,
            readSequence: read.sequence,
            revision: 0,
            ...listing,
          }),
        failed: () => {
          if (!joining) this.records.loseRuntime(connection.id)
        },
        // A detached watch can no longer vouch for control.
        closed: () => {
          if (this.followed.get(id)?.following !== following) return
          this.followed.delete(id)
          this.records.loseRuntime(connection.id)
        },
      })
      joining = false
      this.followed.set(id, { key: connectionKey(connection), following })
    }
  }

  /**
   * Tells each window's viewers of a change in who holds it, or whether people keep it; a
   * recording of the window marks who took it over, and whether they let it go or a person took
   * it back.
   */
  private show(
    takeovers: AutomationTakeover[],
    released: ReadonlyMap<string, AutomationReleaseReason>,
  ) {
    const shown = new Map<string, AutomationWindowState>()
    const entry = (terminal: TerminalRef) =>
      shown.getOrInsertComputed(terminal.terminalId, () => ({ ...nothingShown }))
    for (const item of takeovers)
      entry(item).takeover = { sessionId: item.sessionId, name: item.name }
    for (const item of this.records.exclusiveWindows()) entry(item).exclusive = true
    const previous = this.shown
    this.shown = shown
    for (const id of new Set([...previous.keys(), ...shown.keys()])) {
      const before = previous.get(id) ?? nothingShown,
        after = shown.get(id) ?? nothingShown
      if (isDeepStrictEqual(before, after)) continue
      if (before.takeover?.sessionId !== after.takeover?.sessionId) {
        if (before.takeover)
          this.options.recordings.mark(
            id,
            releaseMarks[released.get(id) ?? 'release'](before.takeover.name),
          )
        if (after.takeover) this.options.recordings.mark(id, `taken over by ${after.takeover.name}`)
      }
      void this.options.terminals.publish(id, after)
    }
  }

  /** An opted-in Asset transfer keeps the connection's own scope and its session's policy. */
  async authorizeAsset(
    connection: Connection,
    id: string,
    operation: Permission,
    target: string,
    socket: Duplex,
    work: (allowed: (assetId?: string) => boolean, signal: AbortSignal) => Promise<void>,
  ): Promise<boolean> {
    if (socket.destroyed || socket.readableEnded) return false
    const session = this.records.session(id)
    if (
      !session ||
      session.connectionId !== connection.id ||
      !cliSettingsOf(this.store, connection).automation
    )
      return false
    const abort = new AbortController()
    const stop = () => abort.abort()
    socket.once('close', stop)
    try {
      return await this.flight(session, abort.signal, async (inFlight, signal) => {
        const policy = this.records.decision(session, operation, target)
        const answer =
          policy === 'ask'
            ? await this.prompts.ask(
                session,
                {
                  operation,
                  scope: target,
                  label: target ? this.records.objectName(target) : operation,
                },
                'take',
                socket,
                signal,
              )
            : policy
        const allowed = (assetId = target) => {
          const current = this.records.session(id)
          if (!current || socket.destroyed) return false
          const decision = this.records.decision(current, operation, assetId)
          if (assetId !== target && this.records.rule(id, operation, assetId) === 'ask')
            return false
          return decision === 'allow' || (decision === 'ask' && answer === 'once')
        }
        const accepted = !signal.aborted && answer !== 'deny' && answer !== 'expired' && allowed()
        if (this.records.session(id)) {
          this.records.active(session)
          this.log(session.id, undefined, {
            event: 'operation',
            operation,
            label: target ? this.records.objectName(target) : operation,
            objectId: target || undefined,
            result: accepted ? 'allow' : 'deny',
          })
        }
        if (!accepted) return false
        inFlight.asset = { operation, target, once: answer === 'once' }
        await work(allowed, signal)
        return true
      })
    } catch {
      return false
    } finally {
      socket.off('close', stop)
    }
  }

  /**
   * An upload between a controller and the terminal it holds, in either direction. Bytes follow
   * the header; it is tracked and cancelled like any other request needing a takeover.
   */
  async upload(
    connection: Connection,
    origin: string | undefined,
    header: Record<string, unknown>,
    socket: Duplex,
  ): Promise<void> {
    if (socket.destroyed) return
    const abort = new AbortController()
    const stop = () => abort.abort()
    const idle = setTimeout(stop, 5 * 60_000)
    idle.unref()
    socket.once('close', stop)
    try {
      const { target, session: named, files } = uploadSchema.parse(header)
      const outbound = target !== undefined
      if (outbound !== (named !== undefined)) throw invalid()
      const terminalId = outbound ? parseId('terminal', target) : origin
      if (!terminalId)
        throw new Refused(outbound ? 'automation-target-not-found' : 'automation-no-controller')
      const window = { terminalId }
      const held = this.records.takeover(window)
      const session = outbound
        ? await this.session(connection.id, named)
        : held && this.records.session(held.sessionId)
      if (!session) throw new Refused('automation-no-controller')
      const holder = this.mustHold(session, window)
      const entry = this.store.directory.find(terminalId)
      if (!entry) throw missing()
      const remote = this.store.requireRuntime(entry.runtimeId).connection
      const destination = outbound ? remote : this.store.requireConnection(session.connectionId)
      if (!outbound && connection.id !== remote.id) throw new Refused('automation-forbidden')
      if (connection.id === destination.id) throw new Refused('automation-same-connection')
      // reconcile() follows the session's own connection; the other one is checked here.
      const enabled = () =>
        cliSettingsOf(this.store, outbound ? destination : connection).automation
      if (!enabled()) throw new Refused('automation-disabled')
      try {
        files.forEach(validateInboxFile)
      } catch {
        throw new Refused('automation-invalid-file')
      }
      const operation = outbound ? 'terminals.upload' : 'upload'
      const note = (label: string, result: 'ok' | 'failed') =>
        this.log(session.id, holder, {
          event: 'operation',
          operation,
          label: readableName(label),
          result,
        })
      const take = byteReader(socket)
      await this.flight(session, abort.signal, async (inFlight, signal) => {
        inFlight.input = holder
        socket.write(jsonLine({ ok: true }))
        for (const file of files) {
          signal.throwIfAborted()
          let path: string
          try {
            path = await writeInboxFile(destination, file, take(file.size), signal, () => {
              idle.refresh()
              if (!enabled()) throw new Refused('automation-disabled')
            })
            signal.throwIfAborted()
          } catch (error) {
            if (this.records.session(session.id)) note(file.name, 'failed')
            throw error
          }
          note(file.name, 'ok')
          socket.write(jsonLine({ ok: true, path }))
        }
        socket.end()
      })
    } catch (error) {
      endWith(socket, {
        ok: false,
        ...(error instanceof ConnectionOffline
          ? { reason: 'automation-receiver-offline' }
          : refusal(error, 'automation-transfer-failed')),
      })
    } finally {
      clearTimeout(idle)
      socket.off('close', stop)
    }
  }

  // A terminal's request, over its connection's command socket.
  async serve(
    connection: RuntimeConnection,
    window: { id: string; name: string } | undefined,
    header: Record<string, unknown>,
    socket: Duplex,
  ): Promise<void> {
    // A request waits for people and programs as long as they take; it ends when its CLI does.
    const abort = new AbortController()
    const stop = () => abort.abort()
    const reject = () => socket.destroy()
    socket.on('data', reject)
    socket.once('end', stop)
    socket.once('close', stop)
    // A CLI may have gone while its request was matched to a pane: then nothing it asked is done.
    if (socket.destroyed || socket.readableEnded) abort.abort()
    socket.resume()
    const reply = (value: object) => {
      if (!socket.destroyed && !socket.writableEnded) socket.end(jsonLine(value))
    }
    try {
      const parsed = requestSchema.safeParse(header)
      if (!parsed.success) return reply({ ok: false, reason: 'automation-invalid' })
      // The CLI names the pane's window only when its connection lists the pane: a pane it does
      // not know, whatever the CLI says, is outside any pane ('').
      const pane = window && typeof header.paneId === 'string' ? header.paneId : ''
      reply({
        ok: true,
        ...(await this.handle(connection, window, pane, parsed.data, socket, abort.signal)),
      })
    } catch (error) {
      if (abort.signal.aborted) return void socket.destroy()
      reply({ ok: false, ...refusal(error) })
    } finally {
      socket.off('data', reject)
      socket.off('end', stop)
      socket.off('close', stop)
    }
  }

  private async handle(
    connection: RuntimeConnection,
    window: { id: string; name: string } | undefined,
    pane: string,
    request: Request,
    socket: Duplex,
    signal: AbortSignal,
  ): Promise<object> {
    if (request.action === 'start') {
      // Recheck the origin before starting a session. Unmanaged CLI callers have none.
      if (window) {
        const listing = await this.targets.listing(connection)
        if (listing.status !== 'online') throw new Refused('automation-offline')
        if (!this.store.directory.find(window.id)) throw missing()
      }
      // A CLI gone meanwhile starts nothing.
      signal.throwIfAborted()
      // A connection runs a few sessions at once; one more is refused, and its CLI is told which
      // run, so that one can be ended: nothing ends on its own to make room. It learns the ids of
      // those its own terminal and pane started alone: another's are its to use, ended in Canvas.
      const running = this.records.sessionsOf(connection.connectionId)
      const limit = this.store.settings().automation.sessionLimit
      if (running.length >= limit) {
        const named = await this.targets.windowNames()
        throw new Refused('automation-limit', {
          limit,
          sessions: running.map((item) => ({
            ...(item.pane === pane && item.terminalId === window?.id ? { id: item.id } : {}),
            name: item.name,
            ...(item.terminalId ? { origin: named(item as TerminalRef) } : {}),
          })),
        })
      }
      const session = this.records.start(
        sessionName(request.name, window?.name ?? connection.connectionName),
        connection.connectionId,
        window ? connection.id : undefined,
        window?.id,
        pane,
      )
      // A session that begins is said once, to every browser, as any other notice is.
      this.options.terminals.announce({
        kind: 'session',
        connectionId: connection.connectionId,
        sessionId: session.id,
        title: session.name,
        ...(session.runtimeId ? { runtimeId: session.runtimeId } : {}),
        ...(session.terminalId ? { terminalId: session.terminalId } : {}),
      })
      return { session: session.id, name: session.name }
    }
    const session = await this.session(connection.connectionId, request.session)
    signal.throwIfAborted()
    this.records.active(session)
    if (request.action === 'end') {
      this.records.end((item) => item.id === session.id, 'end')
      return {}
    }
    // From here the request lasts as long as it must: it stops when its session ends.
    return this.flight(session, signal, (inFlight, stopped) =>
      this.serveSession(session, request, socket, stopped, inFlight),
    )
  }

  /** Runs a request that needs its session's takeover; it stops when the session or takeover goes. */
  private async flight<T>(
    session: AutomationSession,
    signal: AbortSignal,
    work: (inFlight: InFlight, signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const inFlight: InFlight = { sessionId: session.id, abort: new AbortController() }
    this.inFlight.add(inFlight)
    const stopped = AbortSignal.any([signal, inFlight.abort.signal])
    try {
      return await abortable(work(inFlight, stopped), stopped)
    } catch (error) {
      // Sent first, the input may have been typed: the runtime does not say how far it got.
      const sent = inFlight.sent ? { sent: true } : {}
      if (inFlight.why === 'ended')
        throw new Refused('automation-session-ended', {
          because: this.records.endedBecause(session.id),
          ...sent,
        })
      if (inFlight.why === 'released')
        throw new Refused('automation-released', { because: inFlight.released, ...sent })
      if (inFlight.why === 'unauthorized') throw new Refused('automation-unauthorized', sent)
      // Whatever stops it after its input went, its CLI is told the input went: a retry can tell.
      if (inFlight.sent) {
        const { reason, ...extra } = refusal(error)
        throw new Refused(String(reason), { ...extra, ...sent })
      }
      throw error
    } finally {
      this.inFlight.delete(inFlight)
      // Its last request ends now: a minute from now, with nothing else under way, it is idle.
      if (this.records.session(session.id)) this.records.active(session)
    }
  }

  private workspaceRequest(
    session: AutomationSession,
    operation: NonNullable<Request['operation']>,
    request: Request,
    socket: Duplex,
    signal: AbortSignal,
    inFlight: InFlight,
  ) {
    return runOperation(
      this.workspace,
      {
        current: () => {
          signal.throwIfAborted()
          return this.records.require(session.id)
        },
        read: async (resolved) => {
          inFlight.allowedOnce = await this.authorize(session, resolved, 'read', socket, signal)
          inFlight.reads = resolved.target
        },
        ask: (operation, target, label, window) =>
          this.prompts.ask(
            session,
            {
              operation,
              scope: target,
              label: readableName(label),
              action: operation === 'composer' ? request.operation : undefined,
            },
            'take',
            socket,
            signal,
            window,
          ),
      },
      operation,
      request.target ?? '',
      request.args ?? {},
    )
  }

  private releaseSession(session: AutomationSession, target: string, signal: AbortSignal) {
    // Giving control back only needs the session's recorded ownership, even offline.
    const id = parseId('terminal', target)
    if (!id || !this.store.directory.find(id)) throw missing()
    signal.throwIfAborted()
    return { released: this.records.release({ terminalId: id }, 'release', session.id) }
  }

  private async serveSession(
    session: AutomationSession,
    request: Request,
    socket: Duplex,
    signal: AbortSignal,
    inFlight: InFlight,
  ): Promise<object> {
    if (request.action === 'status') return { session: await this.status(session) }
    if (request.action === 'ls') return { terminals: await this.list(session) }
    if (request.action === 'workspace' && request.operation)
      return this.workspaceRequest(session, request.operation, request, socket, signal, inFlight)
    if (!targetActions.has(request.action) || !request.target) throw invalid()
    if (request.action === 'release') return this.releaseSession(session, request.target, signal)
    const resolved = await this.targets.resolve(request.target)
    const window = resolved.target
    const control = this.options.control(resolved.connection)
    const caller = `canvas:${session.id}`
    // The last check before the request changes anything: its CLI still waits for it, and its
    // session still runs. Everything the request did before was waiting or reading.
    const gate = () => {
      signal.throwIfAborted()
      if (!this.store.directory.find(window.terminalId)) throw missing()
      return this.records.require(session.id)
    }
    switch (request.action) {
      case 'read': {
        inFlight.allowedOnce = await this.authorize(session, resolved, 'read', socket, signal)
        inFlight.reads = window
        const result = await control.read(
          resolved.connection,
          resolved.address,
          request.lines,
          signal,
        )
        this.records.log.count(this.records.require(session.id).id, resolved.target, 'reads')
        return result
      }
      case 'wait': {
        inFlight.allowedOnce = await this.authorize(session, resolved, 'read', socket, signal)
        inFlight.reads = window
        const result =
          request.quiet === undefined
            ? await control.wait(
                resolved.connection,
                resolved.address,
                { caller, timeout: request.timeout, output: request.output },
                signal,
              )
            : await waitForQuiet(
                control,
                resolved.connection,
                resolved.address,
                request.quiet,
                request.timeout,
                signal,
              )
        this.records.log.count(this.records.require(session.id).id, resolved.target, 'reads')
        return result
      }
      case 'take': {
        this.takeable(session, resolved)
        const once = await this.authorize(session, resolved, 'take', socket, signal)
        this.takeable(session, resolved)
        this.records.take(gate(), resolved.target, once)
        return {}
      }
    }
    // Input: only from the session holding the window, which a person may take back meanwhile.
    this.mustHold(session, window)
    inFlight.input = window
    // The gate as the runtime issues the input, where input happens: the session must still hold
    // the window, and once it passes, the write is counted and the request has sent, before
    // anything can fail. What follows, a wait for the outcome, reads by the session's rights.
    const input = {
      signal,
      ready: () => {
        const current = gate()
        if (!this.holds(current, window)) throw new Refused('automation-released')
        inFlight.sent = true
        inFlight.reads = window
        this.records.active(current, window)
        this.records.log.count(current.id, resolved.target, 'writes')
      },
    }
    if (request.action === 'send') {
      if (request.text === undefined) throw invalid()
      const result = await control.send(
        resolved.connection,
        resolved.address,
        request.text,
        { caller, wait: request.wait, timeout: request.timeout, force: request.force },
        input,
      )
      // What a send answered was the input; what the program does after it is a wait's to say.
      return { sent: true, ...(result.wait ? { wait: result.wait } : {}) }
    }
    if (request.action === 'keys') {
      if (!request.keys) throw invalid()
      await control.keys(resolved.connection, resolved.address, request.keys, { caller, input })
      return {}
    }
    return await control.interrupt(resolved.connection, resolved.address, {
      timeout: request.timeout,
      input,
    })
  }

  /**
   * The session a request names, by the id its start gave: a connection may run several, from one
   * pane or from many, and none is ever guessed. It is of this connection, or it is none.
   */
  private async session(connectionId: string, id: string | undefined) {
    if (!id) throw new Refused('automation-no-session')
    const found = this.records.session(id)
    if (!found || found.connectionId !== connectionId) {
      const because = found ? undefined : this.records.endedBecause(id)
      throw because
        ? new Refused('automation-session-ended', { because })
        : new Refused('automation-no-session')
    }
    if (found.terminalId && found.runtimeId)
      await this.targets.listing(this.store.requireRuntime(found.runtimeId).runtime)
    return this.records.require(found.id)
  }

  /** A takeover the session may ask for: not of a window a person keeps, nor one held by another. */
  private takeable(session: AutomationSession, resolved: Resolved) {
    const window = resolved.target
    const held = this.records.takeover(window)
    const origin = this.records.sessions().some((item) => item.terminalId === window.terminalId)
    const because = origin
      ? 'origin'
      : this.records.exclusive(window) || this.options.terminals.expanded(window.terminalId)
        ? 'exclusive'
        : held && held.sessionId !== session.id
          ? 'taken'
          : undefined
    if (!because) return
    this.log(session.id, resolved.target, { event: 'refused', access: 'take', because })
    throw new Refused(`automation-${because}`, this.holderFor(session, window, held))
  }
  /** Records an event in a session's timeline and publishes it to every viewer. */
  private log(sessionId: string, target: AutomationLogTarget | undefined, event: AutomationEvent) {
    this.records.log.event(sessionId, target, event)
    this.records.touched()
    this.store.publish()
  }
  /** Who holds a window, said only to a session that may read it. */
  private holderFor(session: AutomationSession, window: TerminalRef, held?: { name: string }) {
    return held && this.mayRead(this.records.require(session.id), window) ? { by: held.name } : {}
  }
  /** Refuses unless the session holds the window; returns the takeover as recorded. */
  private mustHold(session: AutomationSession, window: TerminalRef) {
    const held = this.records.takeover(window)
    if (held?.sessionId !== session.id)
      throw new Refused(
        held ? 'automation-taken' : 'automation-not-taken',
        this.holderFor(session, window, held),
      )
    return held
  }

  /** Whether the session holds the window. */
  private holds(session: AutomationSession, window: TerminalRef) {
    return this.records.takeover(window)?.sessionId === session.id
  }
  private mayRead(session: AutomationSession, window: TerminalRef) {
    return this.records.decision(session, 'terminals.read', window.terminalId) === 'allow'
  }
  /**
   * Allowed by the session's rights (its preset, a grant, or for reading its takeover); else a
   * person decides. True when a person allowed this one request and left no right behind.
   */
  private async authorize(
    session: AutomationSession,
    resolved: Resolved,
    access: AutomationAccess,
    socket: Duplex,
    signal: AbortSignal,
  ): Promise<boolean> {
    const window = resolved.target
    const current = this.records.require(session.id)
    const operation: Permission = access === 'read' ? 'terminals.read' : 'terminals.take'
    const allowed = (by: AutomationSession) => {
      const decision = this.records.decision(by, operation, window.terminalId)
      if (decision === 'deny') throw new Refused('automation-forbidden')
      return decision === 'allow'
    }
    if (allowed(current)) return false
    const answer = await this.prompts.ask(
      current,
      { terminalId: window.terminalId },
      access,
      socket,
      signal,
      window,
    )
    if (answer === 'expired') throw new Refused('automation-timeout')
    if (answer === 'deny') throw new Refused('automation-denied')
    if (!this.store.directory.find(window.terminalId)) throw missing()
    return !allowed(this.records.require(session.id))
  }

  private async list(session: AutomationSession) {
    const listings = await this.targets.listings()
    const current = this.records.require(session.id)
    const takeovers = this.records.takeovers()
    const origins = new Set(this.records.sessions().map((s) => s.terminalId))
    const result = []
    for (const { runtime, snapshot } of listings) {
      for (const space of snapshot.spaces)
        for (const window of space.terminals) {
          const key = { terminalId: window.id }
          const held = takeovers.find((item) => item.terminalId === window.id)
          // What the session may do here without asking, as the page shows it. Listing names and
          // titles is discovery, not access: a session with no rights still has to find the
          // terminal it means before it can ask for it.
          const identity = terminalRef(runtime, window, snapshot.status)
          const origin = origins.has(key.terminalId)
          const access =
            !origin &&
            (held?.sessionId === session.id ||
              this.records.decision(current, 'terminals.take', key.terminalId) === 'allow')
              ? 'take'
              : this.mayRead(current, key)
                ? 'read'
                : 'none'
          const pane = window.panes.find((item) => item.active) ?? window.panes[0]
          result.push({
            ...identity,
            ...(origin ? { origin: true } : {}),
            runtimeId: runtime.id,
            space: space.name,
            title: pane?.terminalTitle || window.name,
            ...(pane?.agent ? { agent: pane.agent } : {}),
            access,
            status: window.status,
            panes: window.panes.length,
            ...(held ? { taken: held.sessionId === session.id ? true : held.name } : {}),
            ...(this.records.exclusive(key) || this.options.terminals.expanded(key.terminalId)
              ? { exclusive: true }
              : {}),
          })
        }
    }
    return result
  }

  /** A session as its `status` shows it, or why it is refused; asking is not activity. */
  async sessionStatus(
    connectionId: string,
    id: string,
  ): Promise<SessionStatus | { refused: Refusal }> {
    try {
      return await this.status(await this.session(connectionId, id))
    } catch (error) {
      return { refused: refusal(error) }
    }
  }

  private async status(session: AutomationSession): Promise<SessionStatus> {
    const named = await this.targets.windowNames()
    const current = this.records.require(session.id)
    return {
      id: current.id,
      name: current.name,
      preset: current.preset,
      rules: this.records.rules(current.id),
      edits: this.edits.list().filter((item) => item.sessionId === current.id),
      ...(current.terminalId ? { origin: named(current as TerminalRef) } : {}),
      grants: this.records
        .grants(current.id)
        .map((grant) => ({ ...named(grant), access: grant.access })),
      takeovers: this.records
        .takeovers()
        .filter((item) => item.sessionId === current.id)
        .map(named),
    }
  }

  [Symbol.dispose]() {
    clearInterval(this.sweeper)
    this.store.off('unplace', this.unplaced)
    this.store.off('change', this.reconcile)
    for (const { following } of this.followed.values()) following[Symbol.dispose]()
    this.followed.clear()
    this.prompts.settleWhere(() => true, 'deny')
    for (const request of this.inFlight) request.abort.abort()
  }
}

/** A runtime's refusal as a reason the CLI knows; its own words stay on the server. */
function refusal(error: unknown, fallback = 'automation-failed'): Refusal {
  if (error instanceof LayoutConflict) return { reason: 'automation-conflict' }
  if (error instanceof z.ZodError) return { reason: 'automation-invalid' }
  if (error instanceof Refused) return { reason: error.reason, ...error.extra }
  if (error instanceof CoreRpcError && error.kind)
    return ['not_found', 'finished', 'blocked', 'status_mismatch', 'unavailable'].includes(
      error.kind,
    )
      ? { reason: `automation-terminal-${error.kind.replace('_', '-')}` }
      : { reason: fallback }
  if (error instanceof HerdrApiError && /not found/u.test(error.message))
    return { reason: 'automation-terminal-not-found' }
  return { reason: fallback }
}
