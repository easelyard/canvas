// `canvas automation`: a session a terminal starts, through which it reads and drives other
// terminals. Every request is decided here, on the server: reads need the session's trust, a
// grant or a person's answer; input needs a takeover of the window, which locks every browser's
// input to it and refuses every other session's; a window a person keeps refuses takeovers.
import { randomUUID } from 'node:crypto'
import type { Socket } from 'node:net'
import { z } from 'zod'
import {
  AUTOMATION_TEXT_BYTES,
  trustCovers,
  type AutomationAccess,
  type AutomationAnswer,
  type AutomationLogTarget,
  type AutomationPrompt,
  type AutomationTrust,
  type AutomationView,
  type AutomationWindow,
} from '../shared/automation.ts'
import {
  sessionName,
  type AutomationRecords,
  type AutomationSession,
} from './automation-records.ts'
import { cliSettingsOf } from './cli-permissions.ts'
import { CoreRpcError } from './core/rpc.ts'
import { HerdrApiError } from './herdr/api.ts'
import {
  paneAddress,
  type PaneResource,
  type SourceResource,
  type TerminalControl,
  type WindowResource,
} from './runtimes.ts'
import type { Source, Store } from './state.ts'

const line = (value: unknown) => JSON.stringify(value) + '\n'
const windowKey = (window: AutomationWindow) => `${window.sourceId}/${window.windowId}`

/** What a bridge request may ask; the frame (secret, socket, pane) is checked before this. */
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
  ]),
  session: z.string().uuid().optional(),
  name: z.string().max(200).optional(),
  target: z.string().min(1).max(1000).optional(),
  lines: z.number().int().min(0).max(100_000).optional(),
  timeout: z.number().finite().min(0).max(86_400).optional(),
  output: z.string().min(1).max(4096).optional(),
  // The whole request is one bridge line of at most 16 KiB.
  text: z
    .string()
    .refine((text) => Buffer.byteLength(text) <= AUTOMATION_TEXT_BYTES)
    .optional(),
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

/** A refusal the CLI says in its own fixed words; nothing from a runtime reaches the terminal. */
class Refused extends Error {
  constructor(
    readonly reason: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(reason)
  }
}

/** One terminal a request names: its connection, window and pane, and the pane's address. */
interface Resolved {
  source: Source
  window: WindowResource
  pane: PaneResource
  address: string
  /** How the log names it. */
  target: AutomationLogTarget
}

interface Pending {
  key: string
  prompt: AutomationPrompt
  target: AutomationLogTarget
  answered: Promise<boolean>
  settle(allowed: boolean): void
  waiters: number
  timer: ReturnType<typeof setTimeout>
}

export interface AutomationOptions {
  store: Store
  resources(source: Source): Promise<SourceResource>
  control(source: Source): TerminalControl
  /** Takeovers changed: browsers' input to some windows is locked or unlocked now. */
  locksChanged(): void
  /** How often idle sessions and takeovers are looked for. */
  sweepMs?: number
}

/** Input a session is typing now; it is cancelled when the session no longer holds the window. */
interface Typing {
  sessionId: string
  window: AutomationWindow
  abort: AbortController
}

export class AutomationService implements Disposable {
  private readonly pending = new Map<string, Pending>()
  private readonly typing = new Set<Typing>()
  /** The windows a session holds, as `sourceId/windowId`; every browser input asks this. */
  private held = new Set<string>()
  private readonly sweeper: ReturnType<typeof setInterval>
  private readonly records: AutomationRecords
  private readonly store: Store

  constructor(private readonly options: AutomationOptions) {
    this.store = options.store
    this.records = options.store.automation
    this.sweeper = setInterval(() => this.sweep(), options.sweepMs ?? 60_000)
    this.sweeper.unref()
    this.store.on('change', this.reconcile)
    this.reconcile()
    this.sweep()
  }

  /** Whether a session holds the window: every browser may only read it. */
  locked(sourceId: string, windowId: string): boolean {
    return this.held.has(windowKey({ sourceId, windowId }))
  }

  // What a person does in a browser.
  view(): AutomationView {
    return this.records.view()
  }
  setTrust(sessionId: string, trust: AutomationTrust): boolean {
    return this.records.setTrust(sessionId, trust)
  }
  /** Ends a session at once; its takeovers end with it. */
  revoke(sessionId: string): boolean {
    const { ended } = this.records.end((session) => session.id === sessionId, 'revoked')
    if (ended.length) this.options.locksChanged()
    return ended.length > 0
  }
  revokeGrant(sessionId: string, window: AutomationWindow, access: AutomationAccess) {
    return this.records.revokeGrant(sessionId, window, access)
  }
  /** Keeps the window for people (收回 enters this too): a takeover of it ends at once. */
  setExclusive(window: AutomationWindow, on: boolean) {
    this.records.setExclusive(window, on)
    if (on) this.options.locksChanged()
  }
  /** A person's answer to a prompt; false when it is gone or the answer cannot apply to it. */
  answer(id: string, answer: AutomationAnswer): boolean {
    const pending = [...this.pending.values()].find((item) => item.prompt.id === id)
    if (!pending) return false
    const { prompt } = pending
    if (answer === 'trust-read' && prompt.access !== 'read') return false
    const session = this.records.session(prompt.sessionId)
    if (!session) {
      this.settle(pending, false)
      return false
    }
    if (answer === 'session') this.records.grant(session.id, pending.target, prompt.access)
    // The answer is the one event: it names the trust it set.
    else if (answer === 'trust-read' || answer === 'trust-readwrite')
      this.records.setTrust(session.id, answer === 'trust-read' ? 'read' : 'readwrite', false)
    this.records.log(session, pending.target, { event: 'answer', access: prompt.access, answer })
    this.settle(pending, answer !== 'deny')
    return true
  }

  /**
   * What a connection lists now: a session whose terminal is gone ends, and a takeover of a
   * window that is gone is released. A person's own mark on a window stays until they end it.
   */
  observe(resource: SourceResource) {
    if (resource.status !== 'online') return
    const windows = new Set(resource.spaces.flatMap((space) => space.windows.map((w) => w.id)))
    if (this.records.observe(resource.id, windows)) this.options.locksChanged()
  }

  /** Idle sessions end, idle takeovers are released, and the log keeps within its limits. */
  sweep() {
    const settings = this.store.settings().automation
    const idleBefore = Date.now() - settings.sessionIdleHours * 3_600_000
    const { released } = this.records.end((session) => session.activeAt <= idleBefore, 'idle')
    let changed = released.length > 0
    for (const window of this.records.idleTakeovers(settings.takeoverIdleMinutes * 60_000))
      changed = this.records.release(window, 'idle') || changed
    this.records.prune()
    if (changed) this.options.locksChanged()
  }

  /**
   * After every change: a session whose connection may no longer automate ends; a prompt whose
   * session ended is denied; input a session no longer holds its window for is cancelled before
   * it is typed; and the held windows are read again for the browsers' input.
   */
  private readonly reconcile = () => {
    const disabled = this.records
      .sessions()
      .filter((session) => {
        const source = this.store.get<Source>('source', session.sourceId)
        return !source || !cliSettingsOf(this.store, source).automation
      })
      .map((session) => session.id)
    // Ending publishes a change, which runs this again with them gone.
    if (disabled.length) {
      this.records.end((session) => disabled.includes(session.id), 'disabled')
      this.options.locksChanged()
      return
    }
    for (const pending of this.pending.values())
      if (!this.records.session(pending.prompt.sessionId)) this.settle(pending, false)
    const takeovers = this.records.takeovers()
    this.held = new Set(takeovers.map(windowKey))
    for (const typing of this.typing)
      if (
        !takeovers.some(
          (item) =>
            item.sessionId === typing.sessionId && windowKey(item) === windowKey(typing.window),
        )
      )
        typing.abort.abort()
  }

  // A terminal's request, over its connection's bridge.
  async serve(
    source: Source,
    windowId: string | undefined,
    header: Record<string, unknown>,
    socket: Socket,
  ): Promise<void> {
    // A request waits for people and programs as long as they take; it ends when its CLI does.
    socket.setTimeout(0)
    const abort = new AbortController()
    socket.on('data', () => socket.destroy())
    socket.once('end', () => abort.abort())
    socket.once('close', () => abort.abort())
    socket.resume()
    const reply = (value: object) => {
      if (!socket.destroyed && !socket.writableEnded) socket.end(line(value))
    }
    const parsed = requestSchema.safeParse(header)
    if (!parsed.success) return reply({ ok: false, reason: 'automation-invalid' })
    try {
      reply({
        ok: true,
        ...(await this.handle(source, windowId, parsed.data, socket, abort.signal)),
      })
    } catch (error) {
      if (abort.signal.aborted) return void socket.destroy()
      reply({ ok: false, ...refusal(error) })
    }
  }

  private async handle(
    source: Source,
    windowId: string | undefined,
    request: Request,
    socket: Socket,
    signal: AbortSignal,
  ): Promise<object> {
    if (request.action === 'start') {
      const origin = windowId ? await this.windowName(source, windowId) : undefined
      const session = this.records.start(
        sessionName(request.name, origin ?? source.name),
        source.id,
        windowId,
      )
      return { session: session.id, name: session.name }
    }
    const session = await this.session(source, windowId, request.session)
    this.records.active(session)
    switch (request.action) {
      case 'end':
        this.records.end((item) => item.id === session.id, 'end')
        this.options.locksChanged()
        return {}
      case 'status':
        return { session: await this.status(session) }
      case 'ls':
        return { windows: await this.list(session) }
    }
    if (!targetActions.has(request.action) || !request.target)
      throw new Refused('automation-invalid')
    const resolved = await this.resolve(request.target)
    const window = { sourceId: resolved.source.id, windowId: resolved.window.id }
    this.records.active(session, window)
    const control = this.options.control(resolved.source)
    const caller = `canvas:${session.id}`
    switch (request.action) {
      case 'read': {
        await this.authorize(session, resolved, 'read', socket)
        const result = await control.read(resolved.source, resolved.address, request.lines)
        this.records.count(session, resolved.target, 'reads')
        return result
      }
      case 'wait': {
        await this.authorize(session, resolved, 'read', socket)
        const result = await control.wait(
          resolved.source,
          resolved.address,
          { caller, timeout: request.timeout, output: request.output },
          signal,
        )
        this.records.count(session, resolved.target, 'reads')
        return result
      }
      case 'take': {
        this.takeable(session, resolved)
        await this.authorize(session, resolved, 'take', socket)
        const taken = this.records.take(session, resolved.target)
        if (taken !== 'taken') this.takeable(session, resolved)
        this.options.locksChanged()
        return {}
      }
      case 'release': {
        const released = this.records.release(window, 'release', session.id)
        if (released) this.options.locksChanged()
        return { released }
      }
    }
    // Input: only from the session holding the window.
    const held = this.records.takeover(window)
    if (held?.sessionId !== session.id)
      throw new Refused(
        held ? 'automation-taken' : 'automation-not-taken',
        held ? { by: held.name } : {},
      )
    // A person who takes the window back before the runtime is asked to type stops the input.
    const typing: Typing = { sessionId: session.id, window, abort: new AbortController() }
    this.typing.add(typing)
    const typed = AbortSignal.any([signal, typing.abort.signal])
    try {
      let result: object
      if (request.action === 'send') {
        if (request.text === undefined) throw new Refused('automation-invalid')
        result = await control.send(
          resolved.source,
          resolved.address,
          request.text,
          { caller, wait: request.wait, timeout: request.timeout, force: request.force },
          typed,
        )
      } else if (request.action === 'keys') {
        if (!request.keys) throw new Refused('automation-invalid')
        await control.keys(resolved.source, resolved.address, request.keys, caller, typed)
        result = {}
      } else
        result = await control.interrupt(resolved.source, resolved.address, request.timeout, typed)
      this.records.count(session, resolved.target, 'writes')
      return result
    } catch (error) {
      if (typing.abort.signal.aborted && !signal.aborted) {
        const now = this.records.takeover(window)
        throw new Refused(
          now ? 'automation-taken' : 'automation-not-taken',
          now ? { by: now.name } : {},
        )
      }
      throw error
    } finally {
      this.typing.delete(typing)
    }
  }

  /**
   * The session a request uses: the one it names, of this connection, else the only one its
   * terminal started. A session whose terminal is gone has ended.
   */
  private async session(source: Source, windowId: string | undefined, id: string | undefined) {
    const found = id
      ? this.records.session(id)
      : ((candidates) => (candidates.length === 1 ? candidates[0] : undefined))(
          this.records.sessionsFrom(source.id, windowId),
        )
    if (!found || found.sourceId !== source.id) throw new Refused('automation-no-session')
    if (found.windowId) {
      const listed = await this.options.resources(source).catch(() => undefined)
      if (listed) this.observe(listed)
      if (!this.records.session(found.id)) throw new Refused('automation-no-session')
    }
    return found
  }

  /** A takeover the session may ask for: not of a window a person keeps, nor one held by another. */
  private takeable(session: AutomationSession, resolved: Resolved) {
    const window = { sourceId: resolved.source.id, windowId: resolved.window.id }
    const held = this.records.takeover(window)
    const because = this.records.exclusive(window)
      ? 'exclusive'
      : held && held.sessionId !== session.id
        ? 'taken'
        : undefined
    if (!because) return
    this.records.log(session, resolved.target, { event: 'refused', access: 'take', because })
    this.records.touched()
    this.store.publish()
    throw new Refused(`automation-${because}`, because === 'taken' ? { by: held!.name } : {})
  }

  /** Allowed by the session's trust, a grant or its takeover; else a person decides. */
  private async authorize(
    session: AutomationSession,
    resolved: Resolved,
    access: AutomationAccess,
    socket: Socket,
  ) {
    const window = { sourceId: resolved.source.id, windowId: resolved.window.id }
    const current = this.records.session(session.id) ?? session
    if (
      trustCovers(current.trust, access) ||
      this.records.granted(session.id, window, access) ||
      (access === 'read' && this.records.takeover(window)?.sessionId === session.id)
    )
      return
    if (!(await this.ask(current, resolved, access, socket))) throw new Refused('automation-denied')
  }

  /**
   * Asks every browser with Automation on. The same question from the same session waits for the
   * same answer; no answer in time denies, and a question nobody waits for any more is dropped.
   */
  private ask(
    session: AutomationSession,
    resolved: Resolved,
    access: AutomationAccess,
    socket: Socket,
  ): Promise<boolean> {
    const key = `${session.id}\n${resolved.source.id}\n${resolved.window.id}\n${access}`
    let pending = this.pending.get(key)
    if (!pending) {
      const seconds = this.store.settings().automation.promptSeconds
      let settle!: (allowed: boolean) => void
      const answered = new Promise<boolean>((resolve) => (settle = resolve))
      const created: Pending = (pending = {
        key,
        prompt: {
          id: randomUUID(),
          sessionId: session.id,
          name: session.name,
          origin: {
            sourceId: session.sourceId,
            ...(session.windowId ? { windowId: session.windowId } : {}),
          },
          sourceId: resolved.source.id,
          windowId: resolved.window.id,
          access,
          askedAt: Date.now(),
          expiresAt: Date.now() + seconds * 1000,
        },
        target: resolved.target,
        answered,
        settle,
        waiters: 0,
        timer: setTimeout(() => {
          const current = this.records.session(session.id)
          if (current)
            this.records.log(current, created.target, {
              event: 'answer',
              access,
              answer: 'expired',
            })
          this.settle(created, false)
        }, seconds * 1000),
      })
      pending.timer.unref()
      this.pending.set(key, pending)
      this.publishPrompts()
    }
    const asked = pending
    asked.waiters++
    const leave = () => {
      if (--asked.waiters === 0 && this.pending.get(key) === asked) this.settle(asked, false)
    }
    // A CLI that has gone already waits for nothing.
    if (socket.destroyed) {
      leave()
      return Promise.resolve(false)
    }
    socket.write(line({ state: 'asking', expiresAt: asked.prompt.expiresAt }))
    socket.once('close', leave)
    return asked.answered.finally(() => socket.off('close', leave))
  }
  private settle(pending: Pending, allowed: boolean) {
    if (this.pending.get(pending.key) !== pending) return
    this.pending.delete(pending.key)
    clearTimeout(pending.timer)
    pending.settle(allowed)
    this.publishPrompts()
  }
  private publishPrompts() {
    this.records.prompts = [...this.pending.values()].map((item) => item.prompt)
    this.records.touched()
    this.store.publish()
  }

  /** What every connection lists now; one that cannot be read lists nothing. */
  private async listings(): Promise<Array<{ source: Source; resource: SourceResource }>> {
    const sources = this.store.list<Source>('source')
    return Promise.all(
      sources.map(async (source) => ({
        source,
        resource: await this.options.resources(source).catch((): SourceResource => ({
          id: source.id,
          name: source.name,
          status: 'offline',
          readAt: 0,
          spaces: [],
        })),
      })),
    )
  }
  private async windowName(source: Source, windowId: string) {
    const resource = await this.options.resources(source).catch(() => undefined)
    return resource?.spaces.flatMap((space) => space.windows).find((w) => w.id === windowId)?.name
  }

  /**
   * The terminal a target names: `connection/window[/pane]`, each part a name or an id, a pane
   * also by its place (1 is the first). A window alone means its active pane.
   */
  private async resolve(target: string): Promise<Resolved> {
    const matches: Resolved[] = []
    for (const source of this.store.list<Source>('source')) {
      const rest = [source.name, source.id]
        .filter((name) => target.startsWith(`${name}/`))
        .map((name) => target.slice(name.length + 1))
      if (!rest.length) continue
      const resource = await this.options.resources(source)
      if (resource.status !== 'online') throw new Refused('automation-offline')
      // What a connection lists when it is used is what automation knows of it.
      this.observe(resource)
      for (const window of resource.spaces.flatMap((space) => space.windows))
        for (const remainder of rest)
          for (const name of new Set([window.name, window.id])) {
            const pane =
              remainder === name
                ? (window.panes.find((item) => item.active) ?? window.panes[0])
                : remainder.startsWith(`${name}/`)
                  ? findPane(window.panes, remainder.slice(name.length + 1))
                  : undefined
            const address = pane && paneAddress(source, pane)
            if (pane && address && !matches.some((item) => item.pane === pane))
              matches.push({
                source,
                window,
                pane,
                address,
                target: {
                  sourceId: source.id,
                  windowId: window.id,
                  connection: source.name,
                  window: window.name,
                },
              })
          }
    }
    if (matches.length > 1) throw new Refused('automation-target-ambiguous')
    if (!matches[0]) throw new Refused('automation-target-not-found')
    return matches[0]
  }

  private async list(session: AutomationSession) {
    const current = this.records.session(session.id) ?? session
    const takeovers = this.records.takeovers()
    const result = []
    for (const { source, resource } of await this.listings())
      for (const window of resource.spaces.flatMap((space) => space.windows)) {
        const key = { sourceId: source.id, windowId: window.id }
        const held = takeovers.find(
          (item) => item.sourceId === source.id && item.windowId === window.id,
        )
        const readable =
          current.trust !== 'none' ||
          this.records.granted(session.id, key, 'read') ||
          held?.sessionId === session.id
        if (!readable) continue
        result.push({
          target: `${source.name}/${window.name}`,
          id: `${source.id}/${window.id}`,
          status: window.status,
          panes: window.panes.length,
          ...(held ? { taken: held.sessionId === session.id ? true : held.name } : {}),
          ...(this.records.exclusive(key) ? { exclusive: true } : {}),
        })
      }
    return result
  }

  private async status(session: AutomationSession) {
    const current = this.records.session(session.id) ?? session
    const names = new Map<string, string>()
    for (const { source, resource } of await this.listings())
      for (const window of resource.spaces.flatMap((space) => space.windows))
        names.set(`${source.id}/${window.id}`, `${source.name}/${window.name}`)
    const named = (window: AutomationWindow) =>
      names.get(`${window.sourceId}/${window.windowId}`) ?? `${window.sourceId}/${window.windowId}`
    return {
      id: current.id,
      name: current.name,
      trust: current.trust,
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
    for (const pending of [...this.pending.values()]) this.settle(pending, false)
  }
}

/** A pane by its id, name, Core address, or place in the window (1 is the first). */
function findPane(panes: PaneResource[], name: string): PaneResource | undefined {
  const byName = panes.filter(
    (pane) => pane.id === name || pane.name === name || pane.terminalId === name,
  )
  if (byName.length === 1) return byName[0]
  const index = /^[1-9]\d*$/u.test(name) ? Number(name) - 1 : -1
  return byName.length ? undefined : panes[index]
}

/** A runtime's refusal as a reason the CLI knows; its own words stay on the server. */
function refusal(error: unknown): Record<string, unknown> {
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
