// `canvas automation`: a session a terminal starts, through which it reads and drives other
// terminals. Every request is decided here, on the server: reads need the session's preset, a
// grant or a person's answer; input needs a takeover of the window, which locks every browser's
// input to it and refuses every other session's; a window a person keeps refuses takeovers.
import { setTimeout as sleep } from 'node:timers/promises'
import { randomUUID } from 'node:crypto'
import type { Duplex } from 'node:stream'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import {
  readableName,
  type AutomationAccess,
  type AutomationAnswer,
  type AutomationLogTarget,
  type AutomationPrompt,
  type AutomationReleaseReason,
  type AutomationTakeover,
  type AutomationPreset,
  type AutomationWindow,
  type AutomationWindowState,
} from '../shared/automation.ts'
import { idPattern, parseId, isId } from '../shared/ids.ts'
import { resolveCli } from '../shared/settings.ts'
import {
  automationWindowKey,
  sessionName,
  type AutomationRecords,
  type AutomationSession,
} from './automation-records.ts'
import { CoreRpcError } from './core/rpc.ts'
import { HerdrApiError } from './herdr/api.ts'
import {
  DEFAULT_WAIT_SECONDS,
  paneAddress,
  type PaneResource,
  type RuntimeListing,
  type RuntimeResource,
  type TerminalControl,
  type WaitOutcome,
  type WindowResource,
} from './runtimes.ts'
import {
  LayoutConflict,
  connectionKey,
  connectionRuntime,
  type RuntimeConnection,
  type Connection,
  type Runtime,
  type Store,
} from './state.ts'
import type { FollowListener, Following } from './runtime-follow.ts'
import type { TerminalManager } from './terminals.ts'
import {
  defaultDecision,
  operations,
  type Permission,
  type Decision,
  type Edit,
} from '../shared/operations.ts'
import { WorkspaceAutomation, Refused } from './automation-workspace.ts'
import type { LiveService } from './live.ts'
import type { RecordingService } from './recording.ts'

const line = (value: unknown) => JSON.stringify(value) + '\n'
const windowKey = automationWindowKey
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
  operation: z.enum(Object.keys(operations) as (keyof typeof operations)[]).optional(),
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
const targetActions = new Set<Request['action']>([
  'read',
  'wait',
  'take',
  'release',
  'send',
  'keys',
  'interrupt',
])

/** One terminal a request names: its connection, window and pane, and the pane's address. */
export interface Resolved {
  spaceId: string
  connection: RuntimeConnection
  window: WindowResource
  pane: PaneResource
  address: string
  /** How the log names it. */
  target: AutomationLogTarget
}

interface Pending {
  key: string
  prompt: AutomationPrompt
  target?: AutomationLogTarget
  /** The person's answer; no answer in time, or nobody waiting any more, denies. */
  answered: Promise<AutomationAnswer>
  settle(answer: AutomationAnswer): void
  waiters: number
  /** "Only this time" allows one request; it was taken by one of those waiting. */
  onceTaken?: boolean
  timer: ReturnType<typeof setTimeout>
}

export interface AutomationOptions {
  store: Store
  resources(connection: RuntimeConnection): Promise<RuntimeResource>
  control(connection: RuntimeConnection): TerminalControl
  /** Where a window's automation reaches its viewers, as its other window state does. */
  terminals: Pick<TerminalManager, 'windowState' | 'publish' | 'announce'>
  /** A window's recording marks who took it over and how it was let go. */
  recordings?: Pick<RecordingService, 'mark'> &
    Partial<Pick<RecordingService, 'current' | 'start' | 'stop' | 'clip'>>
  live?: LiveService
  presence?(): readonly object[]
  /** Follows a connection's listing, as the browsers' watches do (followResources). */
  follow?(connection: RuntimeConnection, listener: FollowListener<RuntimeListing>): Following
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
  reads?: AutomationWindow
  /** A person allowed this one read when asked: no later change of rights takes it back. */
  allowedOnce?: boolean
  /** The window its input goes to, which the session must hold until it is written. */
  input?: AutomationWindow
  /** Its input went to the runtime: what follows may not stop it being typed. */
  sent?: boolean
  abort: AbortController
  why?: 'ended' | 'released' | 'unauthorized'
  /** Why its window's takeover ended, when that stopped its input. */
  released?: AutomationReleaseReason
}

export class AutomationService implements Disposable {
  private readonly pending = new Map<string, Pending>()
  private readonly inFlight = new Set<InFlight>()
  /**
   * Each window's automation as its viewers were last told, by `connectionId/windowId`, for windows a
   * session holds or people keep; every browser input asks it.
   */
  private shown = new Map<string, { window: AutomationWindow; state: AutomationWindowState }>()
  private readonly sweeper: ReturnType<typeof setInterval>
  private readonly records: AutomationRecords
  private readonly store: Store
  /** The herdr connections followed while sessions run on them, by connection id. */
  private readonly followed = new Map<string, { key: string; following: Following }>()

  private readonly options
  private readonly workspace: WorkspaceAutomation

  constructor(options: AutomationOptions) {
    this.options = options
    this.store = options.store
    this.records = options.store.automation
    this.workspace = new WorkspaceAutomation(options)
    // A session is at work while a request of it is in flight or a question of it waits.
    this.records.busy = (id) =>
      [...this.inFlight].some((request) => request.sessionId === id) ||
      this.pending.values().some((pending) => pending.prompt.sessionId === id) ||
      this.records.edits.some((item) => item.sessionId === id && item.active)
    this.sweeper = setInterval(() => this.sweep(), options.sweepMs ?? 60_000)
    this.sweeper.unref()
    options.terminals.windowState({
      message: (runtimeId, windowId) => this.windowState(runtimeId, windowId),
      locksInput: (runtimeId, windowId) => this.locked(runtimeId, windowId),
    })
    // Nothing followed herdr while Canvas was not running: what was known of its terminals may be
    // of another start of herdr, whose window ids are the old ones again.
    for (const runtime of this.store.list<Runtime>('runtime'))
      if (runtime.runtime === 'herdr') this.records.loseRuntime(runtime.id)
    this.store.on('change', this.reconcile)
    this.reconcile()
    this.sweep()
  }

  /** Whether a session holds the window: every browser may only read it. */
  locked(runtimeId: string, windowId: string): boolean {
    return !!this.shown.get(windowKey({ runtimeId, windowId }))?.state.takeover
  }
  /** The window's automation, as every viewer of it holds it. */
  windowState(runtimeId: string, windowId: string): AutomationWindowState {
    return this.shown.get(windowKey({ runtimeId, windowId }))?.state ?? nothingShown
  }

  // What a person does in a browser.
  sessions(query: { size: number; page?: number }) {
    return this.records.sessionPage(query)
  }
  sessionView(id: string) {
    return this.records.sessionView(id)
  }
  setPreset(sessionId: string, preset: AutomationPreset): boolean {
    return this.records.setPreset(sessionId, preset)
  }
  setRule(id: string, operation: Permission, target: string, decision: Decision | null) {
    return this.records.setRule(id, operation, target, decision)
  }
  async setRules(
    id: string,
    target: string,
    rules: Array<{ operation: Permission; decision: Decision | null }>,
  ) {
    if (!isId('terminal', target)) return this.records.setRules(id, target, rules)
    const window = this.records.terminal(target)
    if (!window) return false
    const terminal = await this.targetNames(window)
    return !!this.records.terminal(target) && this.records.setRules(id, target, rules, terminal)
  }
  stopEdit(edit: Pick<Edit, 'kind' | 'id' | 'sessionId' | 'undo'>) {
    return this.workspace.stop(edit, true)
  }
  /** Ends a session at once; its takeovers end with it. */
  revoke(sessionId: string): boolean {
    return this.records.end((session) => session.id === sessionId, 'revoked').ended.length > 0
  }
  /** Forgets a session the page keeps as history, with its timeline. */
  forget(sessionId: string): boolean {
    return this.records.forget(sessionId)
  }
  /** Forgets every session the page keeps as history, with its timeline. */
  forgetHistory(): number {
    return this.records.forgetHistory()
  }
  revokeGrant(sessionId: string, window: AutomationWindow, access: AutomationAccess) {
    return this.records.revokeGrant(sessionId, window, access)
  }
  /**
   * What a session may do on a window, set by a person from the session's page: nothing, reading
   * it, or taking it over. The session did not have to ask first; a take grant reads too.
   */
  async setGrant(
    sessionId: string,
    window: AutomationWindow,
    access: AutomationAccess | 'deny' | null,
  ) {
    if (!this.records.session(sessionId) || !this.store.acceptsWindow(window)) return false
    const id = this.records.terminalId(window.runtimeId, window.windowId, undefined)
    const target = await this.targetNames(window)
    if (!this.records.terminal(id)) return false
    const grant = access === 'deny' ? null : access
    if (!this.records.setGrant(sessionId, target, grant)) return false
    const decisions = [
      { operation: 'terminals.read', decision: access === 'deny' ? 'deny' : null },
      {
        operation: 'terminals.take',
        decision: access === 'deny' || access === 'read' ? 'deny' : null,
      },
    ] as const
    const rules = decisions.filter(
      ({ operation, decision }) => decision || this.records.rule(sessionId, operation, id),
    )
    return !rules.length || this.records.setRules(sessionId, id, rules, target)
  }
  /** Keeps the window for people (收回 enters this too): a takeover of it ends at once. */
  setExclusive(window: AutomationWindow, on: boolean) {
    this.records.setExclusive(window, on)
  }
  /** A person's answer to a prompt; false when it is gone or the answer cannot apply to it. */
  answer(id: string, answer: AutomationAnswer): boolean {
    const pending = this.pending.values().find((item) => item.prompt.id === id)
    if (!pending) return false
    const { prompt } = pending
    if (answer === 'preset-view' && prompt.access !== 'read') return false
    const session = this.records.session(prompt.sessionId)
    if (!session) {
      this.settle(pending, 'deny')
      return false
    }
    if (prompt.operation) {
      if (answer === 'preset-view' || answer === 'preset-unsafe') return false
      if (answer === 'session')
        this.records.setRules(
          session.id,
          prompt.windowId,
          [{ operation: prompt.operation, decision: 'allow' }],
          pending.target,
        )
      this.records.log(session, pending.target, {
        event: 'operation',
        operation: prompt.operation,
        resource: prompt.resource!,
        resourceId: prompt.windowId || undefined,
        result: answer,
      })
      this.settle(pending, answer)
      return true
    }
    if (answer === 'session') this.records.grant(session.id, pending.target!, prompt.access)
    // The answer is the one event: it names the preset it set.
    else if (answer === 'preset-view' || answer === 'preset-unsafe')
      this.records.setPreset(session.id, answer === 'preset-view' ? 'view' : 'unsafe', false)
    this.records.log(session, pending.target, { event: 'answer', access: prompt.access, answer })
    this.settle(pending, answer)
    return true
  }

  /**
   * What a connection lists now: a session whose pane or terminal is gone ends, and a takeover of
   * a window that is gone is released. A person's own mark on a window stays until they end it.
   */
  observe(resource: RuntimeResource) {
    const resolved = this.store.resolveRuntime(resource.id)
    if (resource.status !== 'online' || !resolved) return
    const runtime = resolved.runtime
    const windows = resource.spaces.flatMap((space) => space.windows)
    this.records.observe(
      { runtimeId: runtime.id },
      {
        windows: new Set(windows.map((window) => window.id)),
        panes: new Set(
          windows.flatMap((window) => window.panes.flatMap((p) => paneAddress(runtime, p) ?? [])),
        ),
        ...(resource.bootId ? { boot: resource.bootId } : {}),
      },
      resource.readSequence,
    )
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
    for (const window of this.records.idleTakeovers(settings.takeoverIdleMinutes * 60_000))
      this.records.release(window, 'idle')
    this.workspace.sweep()
    this.records.prune()
  }

  /**
   * After every change, the one place that follows it: a session whose connection may no longer
   * automate ends; a prompt or request of a session that ended is cancelled, and so is input
   * whose session no longer holds its window; and when the held windows changed, every browser
   * is told whether it may type.
   */
  private readonly reconcile = () => {
    const defaults = this.store.settings().cli
    const connections = new Map(
      this.store.list<Connection>('connection').map((connection) => [connection.id, connection]),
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
    // Ending or releasing publishes a change, which runs this again with them gone.
    if (disabled.size) {
      this.records.end((session) => disabled.has(session.id), 'disabled')
      return
    }
    // What grants power fails closed: a takeover the session's rights no longer cover goes,
    // unless a person allowed that one take.
    this.workspace.reconcile(sessions)
    const takeovers = this.records.takeovers()
    const uncovered = takeovers.filter((item) => {
      const session = sessions.get(item.sessionId)
      if (!session) return false
      if (
        sessions
          .values()
          .some(
            (origin) => origin.runtimeId === item.runtimeId && origin.windowId === item.windowId,
          )
      )
        return true
      if (item.once) return this.terminalDecision(session, item, 'take') === 'deny'
      return this.terminalDecision(session, item, 'take') !== 'allow'
    })
    if (this.records.releaseAll(uncovered, 'rights')) return
    for (const pending of this.pending.values()) {
      const { sessionId, operation, windowId, access } = pending.prompt
      const session = sessions.get(sessionId)
      if (
        !session ||
        (operation
          ? this.workspace.decision(session, operation, windowId) === 'deny'
          : this.terminalDecision(session, pending.prompt, access) === 'deny')
      )
        this.settle(pending, 'deny')
    }
    // Why takeovers ended since the last change: a window closed, a session let it go or went
    // idle or ended, or a person took it back. Input waiting for one, and its recording, say so.
    const released = this.records.releasedSince()
    for (const request of this.inFlight) {
      const session = sessions.get(request.sessionId)
      if (!session) request.why = 'ended'
      else if (request.input && !request.sent && !this.holds(session, request.input)) {
        request.why = 'released'
        request.released = released.get(windowKey(request.input))
      } else if (request.reads && !request.allowedOnce && !this.mayRead(session, request.reads))
        request.why = 'unauthorized'
      if (request.why) request.abort.abort()
    }
    this.show(takeovers, released)
    this.follow(connections)
  }

  /**
   * Follows each herdr connection that any session, grant or takeover refers to. herdr names no
   * boot, and a restart of herdr always breaks the watch on it, socket or SSH: so a watch that
   * breaks takes every right on that connection's terminals with it (Records.lose), as the
   * conservative reading. A person's mark on a window stays; at worst it keeps automation from a
   * new window that reuses the id.
   */
  private follow(connections: ReadonlyMap<string, Connection>) {
    const { follow } = this.options
    if (!follow) return
    const wanted = new Map<string, RuntimeConnection>()
    for (const id of this.records.referenced()) {
      const connection = connections.get(id)
      if (!connection) continue
      for (const runtime of this.store.list<Runtime>('runtime'))
        if (runtime.connectionId === id && runtime.runtime === 'herdr') {
          const item = connectionRuntime(connection, runtime)
          wanted.set(item.id, item)
        }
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
      const following = follow(connection, {
        snapshot: (listing, read) =>
          this.observe({
            id: connection.id,
            runtime: connection.runtime,
            name: connection.name,
            status: 'online',
            readAt: read.at,
            readSequence: read.sequence,
            ...listing,
          }),
        // A herdr restart always breaks our watch: a broken watch ends every right on its terminals.
        failed: () => {
          if (!joining) this.records.loseRuntime(connection.id)
        },
        // The watch ended for good, for whatever reason: its connections were released, as an edit
        // saved or not releases them. Nothing watched that connection since, so it is lost as a
        // broken watch's is; losing it is a change, after which any right on it is followed anew.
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
    const shown = new Map<string, { window: AutomationWindow; state: AutomationWindowState }>()
    const entry = (window: AutomationWindow) =>
      shown.getOrInsertComputed(windowKey(window), () => ({
        window: { runtimeId: window.runtimeId, windowId: window.windowId },
        state: { ...nothingShown },
      })).state
    for (const item of takeovers)
      entry(item).takeover = { sessionId: item.sessionId, name: item.name }
    for (const item of this.records.exclusiveWindows()) entry(item).exclusive = true
    const previous = this.shown
    this.shown = shown
    for (const key of new Set([...previous.keys(), ...shown.keys()])) {
      const { window } = (shown.get(key) ?? previous.get(key))!
      const before = previous.get(key)?.state ?? nothingShown,
        after = shown.get(key)?.state ?? nothingShown
      if (isDeepStrictEqual(before, after)) continue
      const { runtimeId, windowId } = window
      if (before.takeover?.sessionId !== after.takeover?.sessionId) {
        if (before.takeover)
          this.options.recordings?.mark(
            runtimeId,
            windowId,
            releaseMarks[released.get(key) ?? 'release'](before.takeover.name),
          )
        if (after.takeover)
          this.options.recordings?.mark(runtimeId, windowId, `taken over by ${after.takeover.name}`)
      }
      void this.options.terminals.publish(runtimeId, windowId, after)
    }
  }

  /** An opted-in Asset transfer keeps the connection's own scope and its session's policy. */
  async authorizeAsset(
    connection: Connection,
    id: string,
    operation: Permission,
    target: string,
    socket: Duplex,
  ) {
    const session = this.records.session(id)
    if (
      !session ||
      session.connectionId !== connection.id ||
      !resolveCli(connection.cli, this.store.settings().cli).automation
    )
      return
    const policy = this.workspace.decision(session, operation, target)
    const abort = new AbortController()
    socket.once('close', () => abort.abort())
    const answer =
      policy === 'ask'
        ? await this.ask(
            session,
            {
              operation,
              windowId: target,
              resource: target ? this.records.resourceName(target) : operation,
            },
            'take',
            socket,
            abort.signal,
          )
        : policy
    const allowed = (assetId = target) => {
      const current = this.records.session(id)
      if (!current || socket.destroyed) return false
      const decision = this.workspace.decision(current, operation, assetId)
      if (assetId !== target && this.records.rule(id, operation, assetId) === 'ask') return false
      return decision === 'allow' || (decision === 'ask' && answer === 'once')
    }
    const accepted = answer !== 'deny' && answer !== 'expired' && allowed()
    if (this.records.session(id)) {
      this.records.active(session)
      this.records.log(session, undefined, {
        event: 'operation',
        operation,
        resource: target ? this.records.resourceName(target) : operation,
        resourceId: target || undefined,
        result: accepted ? 'allow' : 'deny',
      })
      this.records.touched()
      this.store.publish()
    }
    return accepted ? allowed : undefined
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
    socket.on('data', () => socket.destroy())
    socket.once('end', () => abort.abort())
    socket.once('close', () => abort.abort())
    // A CLI may have gone while its request was matched to a pane: then nothing it asked is done.
    if (socket.destroyed || socket.readableEnded) abort.abort()
    socket.resume()
    const reply = (value: object) => {
      if (!socket.destroyed && !socket.writableEnded) socket.end(line(value))
    }
    const parsed = requestSchema.safeParse(header)
    if (!parsed.success) return reply({ ok: false, reason: 'automation-invalid' })
    // The CLI names the pane's window only when its connection lists the pane: a pane it does
    // not know, whatever the CLI says, is outside any pane ('').
    const pane = window && typeof header.paneId === 'string' ? header.paneId : ''
    try {
      reply({
        ok: true,
        ...(await this.handle(connection, window, pane, parsed.data, socket, abort.signal)),
      })
    } catch (error) {
      if (abort.signal.aborted) return void socket.destroy()
      reply({ ok: false, ...refusal(error) })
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
      // What the connection lists now: closed panes end their sessions, and the terminal server's
      // boot is known before a session of it starts, so that a new boot ends it.
      const resource = await this.options.resources(connection).catch(() => undefined)
      if (resource) this.observe(resource)
      // A CLI gone meanwhile starts nothing.
      signal.throwIfAborted()
      // A connection runs a few sessions at once; one more is refused, and its CLI is told which
      // run, so that one can be ended: nothing ends on its own to make room. It learns the ids of
      // those its own pane started alone: another pane's are that pane's to use, ended in Canvas.
      const running = this.records.sessionsOf(connection.connectionId)
      const limit = this.store.settings().automation.sessionLimit
      if (running.length >= limit) {
        const named = await this.windowNames()
        throw new Refused('automation-limit', {
          limit,
          sessions: running.map((item) => ({
            ...(item.pane === pane ? { id: item.id } : {}),
            name: item.name,
            ...(item.windowId ? { origin: named(item as AutomationWindow) } : {}),
          })),
        })
      }
      const session = this.records.start(
        sessionName(request.name, window?.name ?? connection.connectionName),
        connection.connectionId,
        connection.id,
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
        ...(session.windowId ? { windowId: session.windowId } : {}),
      })
      return { session: session.id, name: session.name }
    }
    const session = await this.session(connection, request.session)
    this.records.active(session)
    if (request.action === 'end') {
      this.records.end((item) => item.id === session.id, 'end')
      return {}
    }
    // From here the request lasts as long as it must: it stops when its session ends.
    const inFlight: InFlight = { sessionId: session.id, abort: new AbortController() }
    this.inFlight.add(inFlight)
    this.statesChanged()
    const stopped = AbortSignal.any([signal, inFlight.abort.signal])
    try {
      return await abortable(
        this.serveSession(session, request, socket, stopped, inFlight),
        stopped,
      )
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
      this.records.active(session)
      this.statesChanged()
    }
  }

  private async serveSession(
    session: AutomationSession,
    request: Request,
    socket: Duplex,
    signal: AbortSignal,
    inFlight: InFlight,
  ): Promise<object> {
    if (request.action === 'status') return { session: await this.status(session) }
    if (request.action === 'ls') return { windows: await this.list(session) }
    if (request.action === 'workspace' && request.operation) {
      return this.workspace.run(
        session,
        request.operation,
        request.target ?? '',
        request.args ?? {},
        {
          current: () => {
            signal.throwIfAborted()
            return this.current(session)
          },
          resolve: (id) => this.resolve(id),
          read: async (resolved) => {
            inFlight.allowedOnce = await this.authorize(session, resolved, 'read', socket, signal)
            inFlight.reads = resolved.target
          },
          listings: async () => {
            const listings = await this.listings()
            for (const { resource } of listings) this.observe(resource)
            return listings
          },
          ask: (operation, target, label, window) =>
            this.ask(
              session,
              { operation, windowId: target, resource: readableName(label) },
              'take',
              socket,
              signal,
              window,
            ),
        },
      )
    }
    if (!targetActions.has(request.action) || !request.target)
      throw new Refused('automation-invalid')
    const resolved = await this.resolve(request.target)
    const window = { runtimeId: resolved.connection.id, windowId: resolved.window.id }
    const control = this.options.control(resolved.connection)
    const caller = `canvas:${session.id}`
    // The last check before the request changes anything: its CLI still waits for it, and its
    // session still runs. Everything the request did before was waiting or reading.
    const gate = () => {
      signal.throwIfAborted()
      return this.current(session)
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
        this.records.count(this.current(session), resolved.target, 'reads')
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
        this.records.count(this.current(session), resolved.target, 'reads')
        return result
      }
      case 'take': {
        this.takeable(session, resolved)
        const once = await this.authorize(session, resolved, 'take', socket, signal)
        this.takeable(session, resolved)
        const taken = this.records.take(gate(), resolved.target, once)
        if (taken !== 'taken') this.takeable(session, resolved)
        return {}
      }
      case 'release':
        gate()
        return { released: this.records.release(window, 'release', session.id) }
    }
    // Input: only from the session holding the window, which a person may take back meanwhile.
    const held = this.records.takeover(window)
    if (held?.sessionId !== session.id)
      throw new Refused(
        held ? 'automation-taken' : 'automation-not-taken',
        this.holderFor(session, window, held),
      )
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
        this.records.count(current, resolved.target, 'writes')
      },
    }
    if (request.action === 'send') {
      if (request.text === undefined) throw new Refused('automation-invalid')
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
      if (!request.keys) throw new Refused('automation-invalid')
      await control.keys(resolved.connection, resolved.address, request.keys, { caller, input })
      return {}
    }
    return await control.interrupt(resolved.connection, resolved.address, {
      timeout: request.timeout,
      input,
    })
  }

  /** The session as it is now; one that ended meanwhile refuses what was asked of it. */
  private current(session: AutomationSession): AutomationSession {
    const current = this.records.session(session.id)
    if (!current)
      throw new Refused('automation-session-ended', {
        because: this.records.endedBecause(session.id),
      })
    return current
  }

  /**
   * The session a request names, by the id its start gave: a connection may run several, from one
   * pane or from many, and none is ever guessed. It is of this connection, or it is none.
   */
  private async session(connection: RuntimeConnection, id: string | undefined) {
    if (!id) throw new Refused('automation-no-session')
    const found = this.records.session(id)
    if (!found || found.connectionId !== connection.connectionId) {
      const because = found ? undefined : this.records.endedBecause(id)
      throw because
        ? new Refused('automation-session-ended', { because })
        : new Refused('automation-no-session')
    }
    if (found.windowId) {
      const resource = await this.options.resources(connection).catch(() => undefined)
      if (resource) this.observe(resource)
    }
    return this.current(found)
  }

  /** A takeover the session may ask for: not of a window a person keeps, nor one held by another. */
  private takeable(session: AutomationSession, resolved: Resolved) {
    const window = { runtimeId: resolved.connection.id, windowId: resolved.window.id }
    const held = this.records.takeover(window)
    const origin = this.records
      .sessions()
      .some((item) => item.runtimeId === window.runtimeId && item.windowId === window.windowId)
    const because =
      this.records.exclusive(window) || origin
        ? 'exclusive'
        : held && held.sessionId !== session.id
          ? 'taken'
          : undefined
    if (!because) return
    this.records.log(session, resolved.target, { event: 'refused', access: 'take', because })
    this.records.touched()
    this.store.publish()
    throw new Refused(
      origin ? 'automation-origin' : `automation-${because}`,
      this.holderFor(session, window, held),
    )
  }
  /** Who holds a window, said only to a session that may read it. */
  private holderFor(session: AutomationSession, window: AutomationWindow, held?: { name: string }) {
    return held && this.mayRead(this.current(session), window) ? { by: held.name } : {}
  }

  /** Whether the session holds the window. */
  private holds(session: AutomationSession, window: AutomationWindow) {
    return this.records.takeover(window)?.sessionId === session.id
  }
  private terminalDecision(
    session: AutomationSession,
    window: AutomationWindow,
    access: AutomationAccess,
  ): Decision {
    const operation = access === 'read' ? 'terminals.read' : 'terminals.take'
    if (session.preset === 'view' && access === 'take') return 'deny'
    if (this.records.granted(session.id, window, access)) return 'allow'
    const id = this.records.terminalId(window.runtimeId, window.windowId, undefined)
    const policy = this.records.rule(session.id, operation, id)
    if (policy) return policy
    if (access === 'read' && this.holds(session, window)) return 'allow'
    return defaultDecision(session.preset, operation)
  }
  private mayRead(session: AutomationSession, window: AutomationWindow) {
    return this.terminalDecision(session, window, 'read') === 'allow'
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
    const window = { runtimeId: resolved.connection.id, windowId: resolved.window.id }
    const current = this.current(session)
    const allowed = (by: AutomationSession) => {
      const decision = this.terminalDecision(by, window, access)
      if (decision === 'deny') throw new Refused('automation-denied')
      return decision === 'allow'
    }
    if (allowed(current)) return false
    const answer = await this.ask(current, resolved, access, socket, signal)
    if (answer === 'expired') throw new Refused('automation-timeout')
    if (answer === 'deny') throw new Refused('automation-denied')
    return !allowed(this.current(session))
  }

  /**
   * Asks every browser with Automation on. The same question from the same session waits for the
   * same answer; no answer in time denies as expired, and a question nobody waits for any more is
   * dropped.
   */
  private async ask(
    session: AutomationSession,
    resolved: Resolved | { operation: Permission; windowId: string; resource: string },
    access: AutomationAccess,
    socket: Duplex,
    signal: AbortSignal,
    target = 'target' in resolved ? resolved.target : undefined,
  ): Promise<AutomationAnswer> {
    const subject =
      'operation' in resolved
        ? { ...resolved, runtimeId: session.runtimeId ?? '' }
        : { runtimeId: resolved.connection.id, windowId: resolved.window.id }
    const key = JSON.stringify([session.id, subject, access])
    let pending: Pending | undefined = this.pending.get(key)
    if (!pending) {
      const seconds = this.store.settings().automation.promptSeconds
      const { promise: answered, resolve: settle } = Promise.withResolvers<AutomationAnswer>()
      const created: Pending = (pending = {
        key,
        prompt: {
          id: randomUUID(),
          sessionId: session.id,
          name: session.name,
          origin: {
            connectionId: session.connectionId,
            ...(session.runtimeId ? { runtimeId: session.runtimeId } : {}),
            ...(session.windowId ? { windowId: session.windowId } : {}),
          },
          ...subject,
          access,
          askedAt: Date.now(),
          expiresAt: Date.now() + seconds * 1000,
        },
        target,
        answered,
        settle,
        waiters: 0,
        timer: setTimeout(() => {
          const current = this.records.session(session.id)
          if (current)
            this.records.log(
              current,
              created.target,
              created.prompt.operation
                ? {
                    event: 'operation',
                    operation: created.prompt.operation,
                    resource: created.prompt.resource!,
                    resourceId: created.prompt.windowId || undefined,
                    result: 'expired',
                  }
                : {
                    event: 'answer',
                    access,
                    answer: 'expired',
                  },
            )
          this.settle(created, 'expired')
        }, seconds * 1000),
      })
      pending.timer.unref()
      this.pending.set(key, pending)
      this.publishPrompts()
    }
    const asked = pending
    if (!asked) throw new Error('Automation prompt was not created')
    asked.waiters++
    const leave = () => {
      if (--asked.waiters === 0 && this.pending.get(key) === asked) this.settle(asked, 'deny')
    }
    // A request nobody waits for any more (its CLI gone, its session ended) leaves the question,
    // and takes no answer from those still waiting.
    if (signal.aborted) {
      leave()
      return 'deny'
    }
    socket.write(line({ state: 'asking', expiresAt: asked.prompt.expiresAt }))
    signal.addEventListener('abort', leave, { once: true })
    const answer = await asked.answered.finally(() => signal.removeEventListener('abort', leave))
    if (signal.aborted) return 'deny'
    if (answer !== 'once') return answer
    // "Only this time" allows one request; any other that waited on the same question asks again.
    if (!asked.onceTaken) {
      asked.onceTaken = true
      return 'once'
    }
    return this.ask(this.current(session), resolved, access, socket, signal, target)
  }
  private settle(pending: Pending, answer: AutomationAnswer) {
    if (this.pending.get(pending.key) !== pending) return
    this.pending.delete(pending.key)
    clearTimeout(pending.timer)
    pending.settle(answer)
    this.publishPrompts()
  }
  private publishPrompts() {
    this.records.prompts = [...this.pending.values()].map((item) => item.prompt)
    this.records.touched()
    this.store.publish()
  }

  /** What every connection lists now; one that cannot be read lists nothing. */
  private async listings(): Promise<
    Array<{ connection: RuntimeConnection; resource: RuntimeResource }>
  > {
    return Promise.all(
      this.store.list<Runtime>('runtime').map(async (storedRuntime) => {
        const resolved = this.store.resolveRuntime(storedRuntime.id)
        if (!resolved) throw new Error('Runtime not found')
        const connection = resolved.runtime
        const resource = await this.options.resources(connection).catch(() => ({
          id: connection.id,
          runtime: connection.runtime,
          name: connection.name,
          status: 'offline' as const,
          readAt: 0,
          readSequence: 0,
          spaces: [],
        }))
        return { connection, resource }
      }),
    )
  }

  /**
   * The terminal a target names: the id `ls` prints, and nothing else. A name would be read as
   * another window's after a rename or a reboot; an id is issued once and retired with its window.
   */
  private async resolve(target: string): Promise<Resolved> {
    const named = parseId('terminal', target)
    const window = named ? this.records.terminal(named) : undefined
    if (!window) throw new Refused('automation-target-not-found')
    const resolved = this.store.resolveRuntime(window.runtimeId)
    if (!resolved) throw new Refused('automation-target-not-found')
    const connection = resolved.runtime
    const resource = await this.options.resources(connection)
    if (resource.status !== 'online') throw new Refused('automation-offline')
    // What a connection lists when it is used is what automation knows of it.
    this.observe(resource)
    if (!this.records.terminal(named!)) throw new Refused('automation-target-not-found')
    const found = resource.spaces
      .flatMap((space) => space.windows)
      .find((item) => item.id === window.windowId)
    const pane = found && (found.panes.find((item) => item.active) ?? found.panes[0])
    const address = found && pane && paneAddress(connection, pane)
    if (!found || !pane || !address) throw new Refused('automation-target-not-found')
    return {
      connection,
      spaceId: resource.spaces.find((space) => space.windows.includes(found))!.id,
      window: found,
      pane,
      address,
      target: {
        runtimeId: connection.id,
        windowId: found.id,
        connection: connection.connectionName,
        window: found.name,
      },
    }
  }

  private async list(session: AutomationSession) {
    const current = this.current(session)
    const takeovers = this.records.takeovers()
    const result = []
    for (const { connection, resource } of await this.listings()) {
      this.observe(resource)
      for (const space of resource.spaces)
        for (const window of space.windows) {
          const key = { runtimeId: connection.id, windowId: window.id }
          const held = takeovers.find(
            (item) => item.runtimeId === connection.id && item.windowId === window.id,
          )
          // What the session may do here without asking, as the page shows it. Listing names and
          // titles is discovery, not access: a session with no rights still has to find the
          // terminal it means before it can ask for it.
          const terminalId = this.records.terminalId(connection.id, window.id, resource.bootId)
          const origin = this.records
            .sessions()
            .some((item) => item.runtimeId === key.runtimeId && item.windowId === key.windowId)
          const access =
            !origin &&
            (held?.sessionId === session.id ||
              this.terminalDecision(current, key, 'take') === 'allow')
              ? 'take'
              : this.mayRead(current, key)
                ? 'read'
                : 'none'
          // A window's own name and where it lives, the title its active pane reports, and the id
          // every command names it by: what a person reads in Canvas and an agent picks from.
          const pane = window.panes.find((item) => item.active) ?? window.panes[0]
          result.push({
            target: `${connection.connectionName}/${connection.name}/${window.name}`,
            id: terminalId,
            ...(origin ? { origin: true } : {}),
            runtimeId: connection.id,
            spaceId: space.id,
            space: space.name,
            title: pane?.terminalTitle || window.name,
            ...(pane?.agent ? { agent: pane.agent } : {}),
            access,
            status: window.status,
            panes: window.panes.length,
            ...(held ? { taken: held.sessionId === session.id ? true : held.name } : {}),
            ...(this.records.exclusive(key) ? { exclusive: true } : {}),
          })
        }
    }
    return result
  }

  /** A window's names as every connection lists them now, else its ids. */
  private async targetNames(window: AutomationWindow): Promise<AutomationLogTarget> {
    for (const { connection, resource } of await this.listings())
      if (connection.id === window.runtimeId) {
        const found = resource.spaces
          .flatMap((space) => space.windows)
          .find((item) => item.id === window.windowId)
        if (found) return { ...window, connection: connection.connectionName, window: found.name }
      }
    return { ...window, connection: window.runtimeId, window: window.windowId }
  }
  /** How a CLI names windows: `connection/window`, by what every connection lists now. */
  private async windowNames() {
    const names = new Map<string, string>()
    for (const { connection, resource } of await this.listings())
      for (const window of resource.spaces.flatMap((space) => space.windows))
        names.set(
          `${connection.id}/${window.id}`,
          `${connection.connectionName}/${connection.name}/${window.name}`,
        )
    return (window: AutomationWindow) =>
      names.get(`${window.runtimeId}/${window.windowId}`) ??
      `${window.runtimeId}/${window.windowId}`
  }
  /** Publishes when a session went to work or stopped, which only the shared state says. */
  private statesKey = ''
  private statesChanged() {
    const key = JSON.stringify(this.records.states())
    if (key === this.statesKey) return
    this.statesKey = key
    this.store.publish()
  }

  private async status(session: AutomationSession) {
    const current = this.current(session)
    const named = await this.windowNames()
    return {
      id: current.id,
      name: current.name,
      preset: current.preset,
      rules: this.records.rules(current.id),
      edits: this.records.edits.filter((item) => item.sessionId === current.id),
      ...(current.windowId ? { origin: named(current as AutomationWindow) } : {}),
      grants: this.records
        .grants(current.id)
        .map((grant) => ({ target: named(grant), access: grant.access })),
      takeovers: this.records
        .takeovers()
        .filter((item) => item.sessionId === current.id)
        .map((item) => named(item)),
    }
  }

  [Symbol.dispose]() {
    clearInterval(this.sweeper)
    this.store.off('change', this.reconcile)
    for (const { following } of this.followed.values()) following[Symbol.dispose]()
    this.followed.clear()
    for (const pending of [...this.pending.values()]) this.settle(pending, 'deny')
    for (const request of this.inFlight) request.abort.abort()
  }
}

/**
 * The work's result, or the abort: a runtime that ignores its signal still lets the request end.
 * What the work does after that is dropped.
 */
function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  work.catch(() => {})
  return new Promise<T>((resolve, reject) => {
    const aborted = () => reject(signal.reason)
    if (signal.aborted) return aborted()
    signal.addEventListener('abort', aborted, { once: true })
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', aborted))
  })
}

/** A runtime's refusal as a reason the CLI knows; its own words stay on the server. */
function refusal(error: unknown): Record<string, unknown> {
  if (error instanceof LayoutConflict) return { reason: 'automation-conflict' }
  if (error instanceof z.ZodError) return { reason: 'automation-invalid' }
  if (error instanceof Refused) return { reason: error.reason, ...error.extra }
  if (error instanceof CoreRpcError && error.kind)
    return ['not_found', 'finished', 'blocked', 'status_mismatch', 'unavailable'].includes(
      error.kind,
    )
      ? { reason: `automation-terminal-${error.kind.replace('_', '-')}` }
      : { reason: 'automation-failed' }
  if (error instanceof HerdrApiError && /not found/u.test(error.message))
    return { reason: 'automation-terminal-not-found' }
  return { reason: 'automation-failed' }
}
