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
// connection goes away is opened again, as a recording opens it, and the stream follows it.
//
// The credential per server lives here, in Canvas's store, never in the CLI's files and never in
// a browser beyond the one link its owner visits to claim it.
import WebSocket from 'ws'
import type { FrameData } from './herdr/wire.ts'
import { listResources } from './runtimes.ts'
import type { RuntimeConnection, Store } from './state.ts'
import type { LiveTerminal, TerminalManager, TerminalTarget } from './terminals.ts'
import { cssColour, terminalTheme } from '../shared/terminal-theme.ts'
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
import { CastClock, castHeader, castLine, frameOutput, type CastCode } from './recording-cast.ts'

/** How long a socket may take to open before its first connection counts as refused. */
const OPEN_MS = 15_000
/** How long a dropped stream waits to attach again, doubling up to the last. */
const REOPEN_MS = [1_000, 2_000, 5_000, 10_000, 30_000]
/** The most frames a second a stream sends, as a recording keeps: smooth, not a frame per redraw. */
const FRAME_MS = 1000 / 30
/** How often a running stream tells every browser how long it has run, as a recording does. */
const PULSE_MS = 1000
/** A socket this far behind the screen loses frames rather than memory. */
const MAX_BUFFERED = 1024 * 1024

const refusals = {
  'live-active': 'This window is already being streamed',
  'live-unavailable': 'This window cannot be streamed now',
  'live-unauthorized': 'Canvas is not authorized on that server',
  'live-server-unknown': 'That server is not known to Canvas',
  'live-server-busy': 'That server is streaming right now',
  'live-refused': 'The server refused the stream',
} as const
/** A stream refused, by a code each browser says in its own language. */
export class LiveError extends Error {
  constructor(readonly reason: keyof typeof refusals) {
    super(refusals[reason])
  }
}

/** A server Canvas may stream to, with the credential only this process reads. */
export interface LiveServerRecord {
  id: string
  url: string
  /** The credential the server accepts, once its owner claimed one there. */
  installId?: string
  /** When the server last accepted it. */
  authorizedAt?: number
}

/** The part of a socket this service uses, so a test may stand in for one. */
export interface LiveSocket {
  readonly readyState: number
  readonly bufferedAmount: number
  send(data: string): void
  close(code?: number, reason?: string): void
  on(event: 'open' | 'close' | 'error', listener: (...args: unknown[]) => void): void
}

const windowKey = (runtimeId: string, windowId: string) => `${runtimeId}/${windowId}`

/** A producer socket is ws or wss, or nothing: a server cannot name another kind of address. */
function streamSocket(value: string | undefined): string | undefined {
  try {
    const url = new URL(value ?? '')
    return url.protocol === 'ws:' || url.protocol === 'wss:' ? url.toString() : undefined
  } catch {
    return undefined
  }
}

/** The stream's header, as a recording's: where it starts, and in what colours. */
const streamHeader = (cols: number, rows: number) =>
  castHeader({
    cols,
    rows,
    timestamp: Math.floor(Date.now() / 1000),
    theme: {
      fg: cssColour(terminalTheme.foreground),
      bg: cssColour(terminalTheme.background),
      palette: terminalTheme.ansi.map(cssColour).join(':'),
    },
  })

/**
 * One socket to the server's producer endpoint, and what the screen looks like as it last sent
 * it. A connection that opens begins with the stream's header and a full frame, so whatever it
 * missed is shown again rather than replayed.
 */
class Connection {
  private readonly opening: Promise<void>
  private resolveOpen!: () => void
  private rejectOpen!: (reason: unknown) => void
  private connected = false
  private shut = false
  private scene?: FrameData
  private latest?: FrameData
  private frameTimer?: ReturnType<typeof setTimeout>
  private lastFrame = -Infinity
  private size: { cols: number; rows: number }
  /** Event times count from this connection's first event. */
  private readonly clock = new CastClock(performance.now())

  constructor(
    private readonly socket: LiveSocket,
    size: { cols: number; rows: number },
    private readonly onLost: () => void,
  ) {
    this.size = size
    this.opening = new Promise((resolve, reject) => {
      this.resolveOpen = resolve
      this.rejectOpen = reject
    })
    // A socket that never opens refuses the start rather than holding it forever.
    this.opening.catch(() => {})
    socket.on('open', () => {
      this.connected = true
      this.write(streamHeader(this.size.cols, this.size.rows))
      this.resolveOpen()
      this.frame()
    })
    socket.on('error', (reason) => {
      if (!this.connected) this.rejectOpen(reason)
    })
    socket.on('close', () => {
      this.shut = true
      clearTimeout(this.frameTimer)
      if (this.connected) this.onLost()
      else this.rejectOpen(new Error('The socket closed before it opened'))
    })
  }

  /** Settles when the socket opens, or refuses when it does not. */
  opened(): Promise<void> {
    const { promise: timedOut, reject } = Promise.withResolvers<never>()
    const timer = setTimeout(() => reject(new Error('The socket did not open')), OPEN_MS)
    timer.unref()
    return Promise.race([this.opening, timedOut]).finally(() => {
      clearTimeout(timer)
    })
  }

  /** A grid the window showed; the newest of them is sent at most so often. */
  screen(grid: FrameData) {
    this.latest = grid
    if (!this.connected || this.shut || this.frameTimer) return
    const wait = Math.max(0, FRAME_MS - (performance.now() - this.lastFrame))
    this.frameTimer = setTimeout(() => {
      this.frameTimer = undefined
      this.frame()
    }, wait)
  }

  private frame() {
    const grid = this.latest
    this.latest = undefined
    if (!grid || this.shut) return
    if (this.socket.bufferedAmount > MAX_BUFFERED) return
    this.lastFrame = performance.now()
    if (grid.width !== this.size.cols || grid.height !== this.size.rows) {
      this.size = { cols: grid.width, rows: grid.height }
      this.event('r', `${grid.width}x${grid.height}`)
      this.scene = undefined
    }
    const output = frameOutput(grid, this.scene)
    this.scene = grid
    if (output) this.event('o', output)
  }

  private event(code: CastCode, data: string) {
    if (!this.connected || this.shut) return
    this.write(castLine(this.clock.interval(performance.now()), code, data))
  }

  private write(line: string) {
    try {
      this.socket.send(line)
    } catch {
      // A socket that cannot take a frame is closing; its close ends this connection.
    }
  }

  /** Ends the stream: the server takes the run as finished, not interrupted. */
  close() {
    this.shut = true
    clearTimeout(this.frameTimer)
    try {
      this.socket.close(1000, 'ended')
    } catch {
      // Already closed.
    }
  }
}

/** One window's stream: where it goes, and what is attached to it. */
interface Session {
  key: string
  runtimeId: string
  windowId: string
  target: TerminalTarget
  server: { id: string; url: string }
  stream: { id: string; url: string }
  /** The run in progress, which a dropped socket resumes. */
  runToken?: string
  /** The producer endpoint of that run, with its tokens. */
  wsUrl: string
  startedAt: number
  terminal?: LiveTerminal
  attached?: DisposableStack
  connection?: Connection
  /** The newest screen, sent to a connection as it opens. */
  grid?: FrameData
  closing: boolean
  /** How many times the socket has been attached, for the wait before the next. */
  attempt: number
  timer?: ReturnType<typeof setTimeout>
  /** The once-a-second report of how long the stream has run. */
  pulse?: ReturnType<typeof setInterval>
}

export class LiveService {
  private readonly sessions = new Map<string, Session>()
  private stopping = false

  constructor(
    private readonly options: {
      store: Store
      terminals: Pick<TerminalManager, 'open' | 'opened' | 'windowState' | 'publish'>
      /** How the service reaches a server, for a test to stand in for one. */
      connect?(url: string): LiveSocket
      /** The server's API, and the wait before a dropped stream attaches again, for a test. */
      fetch?: typeof fetch
      reopenMs?: readonly number[]
    },
  ) {
    options.terminals.windowState({
      message: (runtimeId, windowId) => this.state(runtimeId, windowId),
    })
    // A window opened again while its stream waited for it is taken up at once.
    options.terminals.opened.subscribe((terminal) => {
      const session = this.sessions.get(windowKey(terminal.runtimeId, terminal.windowId))
      if (session) this.attach(session, terminal)
    })
  }

  private state(runtimeId: string, windowId: string): LiveState {
    const session = this.sessions.get(windowKey(runtimeId, windowId))
    return {
      type: 'live',
      live: session
        ? {
            serverId: session.server.id,
            url: session.stream.url,
            startedAt: session.startedAt,
            ms: Date.now() - session.startedAt,
          }
        : null,
    }
  }
  private publish(runtimeId: string, windowId: string) {
    void this.options.terminals.publish(runtimeId, windowId, this.state(runtimeId, windowId))
  }
  /** The window's stream, as its viewers see it. */
  current(runtimeId: string, windowId: string): LiveDescriptor | null {
    return this.state(runtimeId, windowId).live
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
    return [...this.sessions.values()].some((session) => session.server.id === id)
  }

  /** Every server Canvas knows: the built-in one first, then those added. */
  servers(): LiveServerSummary[] {
    const stored = this.options.store.list<LiveServerRecord>('live-server')
    const all: LiveServerRecord[] = [
      ...(stored.some((server) => server.id === defaultLiveServer.id)
        ? []
        : [{ ...defaultLiveServer }]),
      ...stored,
    ].map((server) => ({ ...server }))
    const summaries = all.map((server) => ({
      id: server.id,
      url: server.url,
      authorized: !!server.installId,
      streaming: this.inUse(server.id),
    }))
    return summaries.sort(
      (a, b) =>
        Number(b.id === defaultLiveServer.id) - Number(a.id === defaultLiveServer.id) ||
        a.url.localeCompare(b.url),
    )
  }

  /** Adds a server the owner names; its credential is made when it is authorized. */
  addServer(value: string): LiveServerSummary {
    const url = liveServerBase(value)
    const existing = this.options.store
      .list<LiveServerRecord>('live-server')
      .find((server) => server.url === url)
    const record =
      existing ?? this.save({ id: url === defaultLiveServer.url ? defaultLiveServer.id : url, url })
    return {
      id: record.id,
      url: record.url,
      authorized: !!record.installId,
      streaming: this.inUse(record.id),
    }
  }

  /** Forgets a server and its credential, once nothing streams to it. */
  removeServer(id: string) {
    if (this.inUse(id)) throw new LiveError('live-server-busy')
    if (id === defaultLiveServer.id) {
      const stored = this.options.store.get<LiveServerRecord>('live-server', id)
      if (stored) this.save({ id, url: stored.url })
      return
    }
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
    if (await liveAuthorized(server.url, server.installId, this.options.fetch)) {
      this.save({ ...server, authorizedAt: Date.now() })
      return { state: 'authorized' }
    }
    this.save({ ...server, authorizedAt: undefined })
    return { state: 'pending' }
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
  async start(
    connection: RuntimeConnection,
    target: TerminalTarget,
    serverId: string,
    streamId?: string,
  ) {
    const key = windowKey(connection.id, target.windowId)
    if (this.stopping) throw new LiveError('live-unavailable')
    if (this.sessions.has(key)) throw new LiveError('live-active')
    const server = this.known(serverId)
    const installId = this.credential(server)
    const terminal = await this.options.terminals.open(connection, target)
    if (this.stopping) throw new LiveError('live-unavailable')
    if (this.sessions.has(key)) throw new LiveError('live-active')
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
      socket = streamSocket(answer.ws_producer_url)
    if (!page || !socket) throw new LiveError('live-refused')
    const session: Session = {
      key,
      runtimeId: connection.id,
      windowId: target.windowId,
      target,
      server: { id: server.id, url: server.url },
      stream: { id: String(answer.id), url: page },
      runToken: answer.run_token,
      wsUrl: socket,
      startedAt: Date.now(),
      closing: false,
      attempt: 0,
    }
    this.sessions.set(key, session)
    this.attach(session, terminal)
    try {
      session.connection = await this.open(session)
    } catch {
      this.sessions.delete(key)
      this.detach(session)
      throw new LiveError('live-refused')
    }
    // A stream that runs counts its time for every browser's menu, as a recording's state does.
    session.pulse = setInterval(() => this.publish(target.runtimeId, target.windowId), PULSE_MS)
    session.pulse.unref()
    this.publish(target.runtimeId, target.windowId)
    return {
      serverId: server.id,
      url: answer.url,
      startedAt: session.startedAt,
      ms: 0,
    } as LiveDescriptor
  }

  /** Ends the window's stream, telling the server its run is finished. */
  async stop(runtimeId: string, windowId: string): Promise<LiveStop> {
    const session = this.sessions.get(windowKey(runtimeId, windowId))
    if (!session) return { ok: false, reason: 'refused' }
    this.sessions.delete(session.key)
    this.end(session)
    this.publish(runtimeId, windowId)
    return { ok: true }
  }

  private end(session: Session) {
    session.closing = true
    clearTimeout(session.timer)
    clearInterval(session.pulse)
    this.detach(session)
    session.connection?.close()
    session.connection = undefined
  }

  /** The server's producer socket for this session's run, opened. */
  private async open(session: Session): Promise<Connection> {
    const socket = this.options.connect?.(session.wsUrl) ?? socketFor(session.wsUrl)
    const connection = new Connection(
      socket,
      session.grid
        ? { cols: session.grid.width, rows: session.grid.height }
        : { cols: session.terminal?.cols ?? 80, rows: session.terminal?.rows ?? 24 },
      () => this.lost(session, connection),
    )
    session.attempt = 0
    try {
      await connection.opened()
    } catch (error) {
      connection.close()
      throw error
    }
    if (session.grid) connection.screen(session.grid)
    return connection
  }

  /** The socket dropped: the same run is taken up again once the server knows it may be. */
  private lost(session: Session, connection: Connection) {
    if (connection !== session.connection) return
    session.connection = undefined
    if (session.closing || this.sessions.get(session.key) !== session) return
    this.retry(session)
  }
  private retry(session: Session) {
    if (session.timer || session.closing || this.sessions.get(session.key) !== session) return
    const delays = this.options.reopenMs ?? REOPEN_MS
    const wait = delays[Math.min(session.attempt++, delays.length - 1)]
    session.timer = setTimeout(() => {
      session.timer = undefined
      void this.resume(session)
    }, wait)
    session.timer.unref()
  }

  private async resume(session: Session) {
    if (session.closing || this.sessions.get(session.key) !== session) return
    const server = this.server(session.server.id)
    if (!server?.installId || !session.terminal)
      return void (await this.stop(session.runtimeId, session.windowId))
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
      const socket = streamSocket(answer.ws_producer_url)
      if (!socket) throw new Error('The server named a socket Canvas cannot use')
      session.runToken = answer.run_token
      session.wsUrl = socket
      session.connection = await this.open(session)
    } catch {
      this.retry(session)
    }
  }

  /** Takes the window's screen, holding it open as a recording does. */
  private attach(session: Session, terminal: LiveTerminal) {
    if (
      session.terminal === terminal ||
      terminal.closed ||
      this.stopping ||
      this.sessions.get(session.key) !== session
    )
      return
    this.detach(session)
    const attached = new DisposableStack()
    attached.use(terminal.hold((removed) => this.away(session, terminal, removed)))
    attached.use(terminal.proc.screen.subscribe(({ grid }) => this.screen(session, grid)))
    session.terminal = terminal
    session.attached = attached
  }
  private detach(session: Session) {
    session.attached?.dispose()
    session.attached = undefined
    session.terminal = undefined
  }
  private screen(session: Session, grid: FrameData) {
    session.grid = grid
    session.connection?.screen(grid)
  }
  /** The window closed: removed, its stream ends; otherwise it is opened again. */
  private away(session: Session, terminal: LiveTerminal, removed: boolean) {
    if (session.terminal !== terminal) return
    this.detach(session)
    if (session.closing || this.sessions.get(session.key) !== session) return
    if (removed) void this.stop(session.runtimeId, session.windowId)
    else this.reopen(session)
  }
  private reopen(session: Session) {
    const delays = this.options.reopenMs ?? REOPEN_MS
    const attempt = session.attempt++
    const wait = delays[Math.min(attempt, delays.length - 1)]
    const timer = setTimeout(() => void this.tryOpen(session), wait)
    timer.unref()
    session.timer = timer
  }
  private async tryOpen(session: Session) {
    session.timer = undefined
    if (session.closing || this.sessions.get(session.key) !== session || session.terminal) return
    const resolved = this.options.store.requireRuntime(session.runtimeId)
    const connection = resolved.runtime
    try {
      this.attach(session, await this.options.terminals.open(connection, session.target))
    } catch {
      // A window its connection no longer lists is gone for good; anything else may come back.
      const listing = await listResources(connection).catch(() => undefined)
      const gone =
        listing?.status === 'online' &&
        !listing.spaces.some((space) =>
          space.windows.some((window) => window.id === session.windowId),
        )
      if (gone) await this.stop(session.runtimeId, session.windowId)
      else if (this.sessions.get(session.key) === session && !session.terminal) this.reopen(session)
    }
  }

  /** Ends every stream; what the server holds stays as its account has it. */
  async close() {
    this.stopping = true
    for (const session of [...this.sessions.values()]) {
      this.sessions.delete(session.key)
      this.end(session)
    }
  }
}

/** A producer socket as the server negotiates it: an asciicast v3 stream in text frames. */
const socketFor = (url: string): LiveSocket =>
  new WebSocket(url, 'v3.asciicast') as unknown as LiveSocket
