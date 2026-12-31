// A window streamed live to an asciinema server: Canvas is the producer, as the CLI's
// `asciinema stream -r` is, but from the window itself rather than from a shell it started.
//
// The screen goes out as an asciicast v3 stream on the server's producer socket — the protocol
// `v3.asciicast`, which the server also speaks to the CLI — drawn by the same pure code a
// recording is (recording-cast.ts), so a live stream and a recording show the same window in the
// same way. Nothing is kept: a frame a slow socket could not take is replaced by the next.
//
// A socket that drops resumes its run with the run token, which keeps what viewers already saw;
// when the server no longer holds that run, another begins under the same stream. A window whose
// connection goes away is opened again, as a recording opens it, and the stream follows it. Either
// may go or come back without the other: a run without its window shows its last screen.
//
// The credential per server lives here, in Canvas's store, never in the CLI's files and never in
// a browser beyond the one link its owner visits to claim it.
import WebSocket from 'ws'
import type { FrameData } from './herdr/wire.ts'
import type { Store } from './state.ts'
import type { TerminalManager } from './terminals.ts'
import type { TerminalMode } from '../shared/terminal-theme.ts'
import {
  defaultLiveServer,
  livePageUrl,
  type LiveDescriptor,
  type LiveServerSummary,
  type LiveState,
  type LiveStop,
  type LiveStreamSummary,
} from '../shared/live.ts'
import {
  LiveApiError,
  liveAuthorized,
  liveConnectUrl,
  liveCreateStream,
  liveInstallId,
  liveServerBase,
  liveStreams,
  liveUpdateStream,
} from './live-api.ts'
import { WindowFollower } from './window-follower.ts'
import { CastClock, CastFrames, castHeader, castLine } from './recording-cast.ts'

/** How long a socket may take to open before its first connection counts as refused. */
const OPEN_MS = 15_000
/** How long a dropped stream waits to attach again, doubling up to the last. */
const REOPEN_MS = [1_000, 2_000, 5_000, 10_000, 30_000]
/** How often a running stream tells every browser how long it has run, as a recording does. */
const PULSE_MS = 1000
/** A socket this far behind the screen loses frames rather than memory. */
const MAX_BUFFERED = 1024 * 1024

const refusals = {
  'live-active': 'This terminal is already being streamed',
  'recording-active': 'This terminal is being recorded',
  'live-unavailable': 'This terminal cannot be streamed now',
  'live-unauthorized': 'Canvas is not authorized on that server',
  'live-server-unknown': 'That server is not known to Canvas',
  'live-server-busy': 'That server is streaming right now',
  'live-refused': 'The server refused the stream',
} as const
/** A stream refused, by a code each browser says in its own language. */
export class LiveError extends Error {
  readonly reason

  constructor(reason: keyof typeof refusals) {
    super(refusals[reason])
    this.reason = reason
  }
}

/** A server Canvas may stream to, with the credential only this process reads. */
export interface LiveServerRecord {
  id: string
  url: string
  /** The credential the server accepts, once its owner claimed one there. */
  installId?: string
}

/** The part of a socket this service uses, so a test may stand in for one. */
export interface LiveSocket {
  readonly readyState: number
  readonly bufferedAmount: number
  send(data: string): void
  close(code?: number, reason?: string): void
  terminate?(): void
  on(event: 'open' | 'close' | 'error', listener: (...args: unknown[]) => void): void
}

/**
 * A producer socket must stay on the server's own host and matching scheme (`https:` -> `wss:`,
 * `http:` -> `ws:`): a server cannot redirect the producer socket elsewhere or downgrade TLS.
 */
function streamSocket(value: string | undefined, serverUrl: string): string | undefined {
  try {
    const server = new URL(serverUrl)
    const protocol =
      server.protocol === 'https:' ? 'wss:' : server.protocol === 'http:' ? 'ws:' : undefined
    if (!protocol) return undefined
    const url = new URL(value ?? '')
    return url.protocol === protocol && url.host === server.host ? url.toString() : undefined
  } catch {
    return undefined
  }
}

/**
 * One socket to the server's producer endpoint, and what the screen looks like as it last sent
 * it. A socket that opens begins with the stream's header and a full frame, so whatever it
 * missed is shown again rather than replayed.
 */
class ProducerSocket {
  private readonly opening = Promise.withResolvers<void>()
  private connected = false
  /** Takes each grid the window shows; one the socket cannot take now is dropped. */
  readonly frames: CastFrames
  /** Event times count from this socket's first event. */
  private readonly clock = new CastClock(performance.now())

  private readonly socket

  constructor(
    socket: LiveSocket,
    theme: TerminalMode,
    size: { cols: number; rows: number },
    onLost: () => void,
  ) {
    this.socket = socket
    this.frames = new CastFrames(
      size,
      (code, data) => socket.send(castLine(this.clock.interval(performance.now()), code, data)),
      () => socket.readyState === WebSocket.OPEN && socket.bufferedAmount <= MAX_BUFFERED,
    )
    // A socket that never opens refuses the start rather than holding it forever.
    this.opening.promise.catch(() => {})
    socket.on('open', () => {
      this.connected = true
      socket.send(
        castHeader({ ...this.frames.size, timestamp: Math.floor(Date.now() / 1000), theme }),
      )
      this.opening.resolve()
    })
    socket.on('error', (reason) => this.opening.reject(reason))
    socket.on('close', () => {
      this.frames.close()
      if (this.connected) onLost()
      else this.opening.reject(new Error('The socket closed before it opened'))
    })
  }

  /** Settles when the socket opens, or refuses when it does not. */
  opened(): Promise<void> {
    const { promise: timedOut, reject } = Promise.withResolvers<never>()
    const timer = setTimeout(() => reject(new Error('The socket did not open')), OPEN_MS)
    timer.unref()
    return Promise.race([this.opening.promise, timedOut]).finally(() => {
      clearTimeout(timer)
    })
  }

  /** Ends the stream: the server takes the run as finished, not interrupted. */
  close() {
    if (this.socket.readyState === WebSocket.CONNECTING && this.socket.terminate)
      this.socket.terminate()
    else this.socket.close(1000, 'ended')
  }
}

/** One window's stream: where it goes, and what is attached to it. */
interface Session {
  terminalId: string
  serverId: string
  stream: { id: string; url: string }
  /** The run in progress, which a dropped socket resumes. */
  runToken?: string
  /** The producer endpoint of that run, with its tokens. */
  wsUrl: string
  startedAt: number
  follower: WindowFollower
  socket?: ProducerSocket
  /** The newest screen, sent to a socket as it opens. */
  grid?: FrameData
  /** The wait before the next socket, and how many failed since the last one that opened. */
  retry?: ReturnType<typeof setTimeout>
  attempt: number
  /** The once-a-second report of how long the stream has run. */
  pulse?: ReturnType<typeof setInterval>
}

export class LiveService {
  private readonly sessions = new Map<string, Session>()
  private stopping = false

  private readonly options

  constructor(options: {
    store: Store
    terminals: Pick<TerminalManager, 'open' | 'opened' | 'windowState' | 'publish'>
    /** Whether a window is being recorded: it is recorded or streamed, never both. */
    recorded(terminalId: string): boolean
    /** How the service reaches a server, for a test to stand in for one. */
    connect?(url: string): LiveSocket
    /** The server's API, and the wait before a dropped stream attaches again, for a test. */
    fetch?: typeof fetch
    reopenMs?: readonly number[]
  }) {
    this.options = options
    options.terminals.windowState({
      message: (terminalId) => this.state(terminalId),
    })
  }

  private state(terminalId: string): LiveState {
    const session = this.sessions.get(terminalId)
    return {
      type: 'live',
      live: session
        ? {
            serverId: session.serverId,
            url: session.stream.url,
            startedAt: session.startedAt,
            ms: Date.now() - session.startedAt,
          }
        : null,
    }
  }
  private publish(terminalId: string) {
    void this.options.terminals.publish(terminalId, this.state(terminalId))
  }
  /** The window's stream, as its viewers see it. */
  current(terminalId: string): LiveDescriptor | null {
    return this.state(terminalId).live
  }

  // Servers and their credentials.

  /** The built-in server stands without a record until it holds a credential. */
  private server(id: string): LiveServerRecord | undefined {
    const stored = this.options.store.get<LiveServerRecord>('live-server', id)
    if (stored) return stored
    return id === defaultLiveServer.id ? { ...defaultLiveServer } : undefined
  }
  private save(server: LiveServerRecord) {
    return this.options.store.put<LiveServerRecord>('live-server', server)
  }
  private known(id: string): LiveServerRecord {
    const server = this.server(id)
    if (!server) throw new LiveError('live-server-unknown')
    return server
  }
  private credential(server: LiveServerRecord): string {
    if (!server.installId) throw new LiveError('live-unauthorized')
    return server.installId
  }

  /** Whether a window streams to a server now: its credential stays while one does. */
  private inUse(id: string) {
    return this.sessions.values().some((session) => session.serverId === id)
  }

  /** Every server Canvas knows: the built-in one first, then those added. */
  servers(): LiveServerSummary[] {
    const added = this.options.store
      .list<LiveServerRecord>('live-server')
      .filter((server) => server.id !== defaultLiveServer.id)
      .sort((a, b) => a.url.localeCompare(b.url))
    return [this.known(defaultLiveServer.id), ...added].map((server) => this.summary(server))
  }
  private summary({ id, url, installId }: LiveServerRecord): LiveServerSummary {
    return { id, url, authorized: !!installId, streaming: this.inUse(id) }
  }

  /** Adds a server the owner names; its credential is made when it is authorized. */
  addServer(value: string): LiveServerSummary {
    const url = liveServerBase(value)
    const existing = this.options.store
      .list<LiveServerRecord>('live-server')
      .find((server) => server.url === url)
    const record =
      existing ?? this.save({ id: url === defaultLiveServer.url ? defaultLiveServer.id : url, url })
    return this.summary(record)
  }

  /** Forgets a server and its credential, once nothing streams to it. */
  removeServer(id: string) {
    if (this.inUse(id)) throw new LiveError('live-server-busy')
    this.options.store.remove('live-server', id)
  }

  /**
   * Forgets the credential Canvas holds for a server and makes another, for its owner to claim:
   * the way back to an unclaimed server when the old credential stopped being accepted.
   */
  reset(id: string): { url: string } {
    const server = this.known(id)
    if (this.inUse(id)) throw new LiveError('live-server-busy')
    this.save({ id, url: server.url })
    return this.authorize(id)
  }

  /**
   * The page its owner visits to claim a credential Canvas made: the server asks them to sign
   * in, and the account the stream belongs to is theirs.
   */
  authorize(id: string): { url: string } {
    const server = this.known(id)
    const record = server.installId ? server : this.save({ ...server, installId: liveInstallId() })
    return { url: liveConnectUrl(record.url, record.installId!) }
  }

  /** Whether the server has taken the credential; a claim is seen as soon as the owner made it. */
  async verify(id: string): Promise<{ state: 'authorized' | 'pending' }> {
    const server = this.known(id)
    if (!server.installId) return { state: 'pending' }
    const authorized = await liveAuthorized(server.url, server.installId, this.options.fetch)
    return { state: authorized ? 'authorized' : 'pending' }
  }

  /** The account's streams on a server, for choosing one to stream to. */
  async streams(id: string, prefix = ''): Promise<LiveStreamSummary[]> {
    const server = this.known(id)
    const streams = await liveStreams(
      server.url,
      this.credential(server),
      prefix,
      this.options.fetch,
    )
    return streams.map((stream) => ({
      id: String(stream.id),
      url: stream.url,
      live: !!stream.live,
      ...(stream.title ? { title: stream.title } : {}),
    }))
  }

  // Streaming.

  /**
   * Streams a window to a server, under the stream whose id is given or a new one. The window is
   * opened if no browser shows it, and held as a recording holds one.
   */
  async start(terminalId: string, serverId: string, streamId?: string): Promise<LiveDescriptor> {
    this.requireFree(terminalId)
    const server = this.known(serverId)
    const installId = this.credential(server)
    const terminal = await this.options.terminals.open(terminalId)
    this.requireFree(terminalId)
    let answer
    try {
      answer = streamId
        ? await liveUpdateStream(server.url, installId, streamId, undefined, this.options.fetch)
        : await liveCreateStream(server.url, installId, this.options.fetch)
    } catch {
      throw new LiveError('live-refused')
    }
    // Nothing is attached yet: a server that names an address Canvas cannot use is refused, and
    // the window closes itself as unwatched as before.
    const page = livePageUrl(answer.url),
      socket = streamSocket(answer.ws_producer_url, server.url)
    if (!page || !socket) throw new LiveError('live-refused')
    if (terminal.closed || !this.options.store.directory.find(terminalId))
      throw new LiveError('live-unavailable')
    // From here on nothing waits until the session is the window's.
    this.requireFree(terminalId)
    const session: Session = {
      terminalId,
      serverId,
      stream: { id: String(answer.id), url: page },
      runToken: answer.run_token,
      wsUrl: socket,
      startedAt: Date.now(),
      attempt: 0,
      follower: new WindowFollower({
        terminalId,
        store: this.options.store,
        terminals: this.options.terminals,
        delays: this.options.reopenMs ?? REOPEN_MS,
        attach: (shown) =>
          shown.proc.screen.subscribe(({ grid }) => {
            session.grid = grid
            session.socket?.frames.show(grid)
          }),
        removed: () => void this.stop(terminalId),
      }),
    }
    this.sessions.set(terminalId, session)
    session.follower.take(terminal)
    try {
      await this.open(session)
    } catch {
      if (!this.isCurrent(session)) throw new LiveError('live-unavailable')
      this.sessions.delete(terminalId)
      this.end(session)
      throw new LiveError('live-refused')
    }
    // A stream that runs counts its time for every browser's menu, as a recording's state does.
    session.pulse = setInterval(() => this.publish(terminalId), PULSE_MS)
    session.pulse.unref()
    this.publish(terminalId)
    return this.current(terminalId)!
  }

  private requireFree(terminalId: string) {
    if (this.stopping) throw new LiveError('live-unavailable')
    if (this.sessions.has(terminalId)) throw new LiveError('live-active')
    if (this.options.recorded(terminalId)) throw new LiveError('recording-active')
  }

  /** Ends the window's stream, telling the server its run is finished. */
  async stop(terminalId: string): Promise<LiveStop> {
    const session = this.sessions.get(terminalId)
    if (!session) return { ok: false, reason: 'refused' }
    this.sessions.delete(session.terminalId)
    this.end(session)
    this.publish(terminalId)
    return { ok: true }
  }

  private end(session: Session) {
    clearTimeout(session.retry)
    clearInterval(session.pulse)
    session.follower[Symbol.dispose]()
    session.socket?.close()
  }

  /** Whether the session is still its window's: one that was stopped is not. */
  private isCurrent(session: Session) {
    return this.sessions.get(session.terminalId) === session
  }

  /** Opens the server's producer socket for this session's run; ending the session closes it. */
  private async open(session: Session) {
    const { grid, follower } = session
    const socket = new ProducerSocket(
      this.options.connect?.(session.wsUrl) ?? socketFor(session.wsUrl),
      this.options.store.settings().terminalTheme,
      grid
        ? { cols: grid.width, rows: grid.height }
        : { cols: follower.terminal?.cols ?? 80, rows: follower.terminal?.rows ?? 24 },
      () => this.lost(session),
    )
    session.socket = socket
    try {
      await socket.opened()
      if (!this.isCurrent(session)) throw new Error('The stream was stopped')
    } catch (error) {
      session.socket = undefined
      socket.close()
      throw error
    }
    session.attempt = 0
    if (session.grid) socket.frames.show(session.grid)
  }

  /** The session has no socket: the same run is taken up again after a while. */
  private lost(session: Session) {
    if (!this.isCurrent(session)) return
    session.socket = undefined
    const delays = this.options.reopenMs ?? REOPEN_MS
    const wait = delays[Math.min(session.attempt++, delays.length - 1)]
    clearTimeout(session.retry)
    session.retry = setTimeout(() => {
      if (this.isCurrent(session)) void this.resume(session)
    }, wait)
    session.retry.unref()
  }

  private async resume(session: Session) {
    if (!this.isCurrent(session)) return
    const server = this.server(session.serverId)
    if (!server?.installId) return void (await this.stop(session.terminalId))
    try {
      let answer
      try {
        answer = await liveUpdateStream(
          server.url,
          server.installId,
          session.stream.id,
          session.runToken,
          this.options.fetch,
        )
      } catch (error) {
        // The run is gone, so another begins under the same stream, as the CLI does.
        if (!(error instanceof LiveApiError && error.type === 'run_superseded')) throw error
        answer = await liveUpdateStream(
          server.url,
          server.installId,
          session.stream.id,
          undefined,
          this.options.fetch,
        )
      }
      if (!this.isCurrent(session)) return
      const socket = streamSocket(answer.ws_producer_url, server.url)
      if (!socket) throw new Error('The server named a socket Canvas cannot use')
      session.runToken = answer.run_token
      session.wsUrl = socket
      await this.open(session)
    } catch {
      this.lost(session)
    }
  }

  /** Ends every stream; what the server holds stays as its account has it. */
  async close() {
    this.stopping = true
    for (const session of [...this.sessions.values()]) {
      this.sessions.delete(session.terminalId)
      this.end(session)
    }
  }
}

/** A producer socket as the server negotiates it: an asciicast v3 stream in text frames. */
const socketFor = (url: string): LiveSocket =>
  new WebSocket(url, 'v3.asciicast') as unknown as LiveSocket
