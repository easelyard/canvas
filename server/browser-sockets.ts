// The sockets browsers open at `/api/terminal`. Each signs in with its session, then carries a
// channel for every window its page shows (terminal-channels.ts). The window's live terminal
// answers most of what a channel says; uploads, drafts and received references are answered here.
import { randomBytes } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import type { WebSocket } from 'ws'
import { logIdentifier } from '../shared/log-line.ts'
import type { RuntimeStatus } from '../shared/status.ts'
import type { AssetStore } from './assets.ts'
import { buildInfo } from './build-info.ts'
import { captureAddress } from './capture-address.ts'
import { sendComposer } from './composer-send.ts'
import { log } from './log.ts'
import { connectionKey } from './model.ts'
import type { ReferenceService } from './references.ts'
import type { Store } from './state.ts'
import {
  serveTerminalChannels,
  TerminalSocket,
  type Recipient,
  type TerminalChannel,
} from './terminal-channels.ts'
import type { TerminalManager } from './terminals.ts'
import type { UploadService } from './uploads.ts'
import { authenticateWebSocket } from './websocket-auth.ts'

/** Who a socket's channels speak for. */
type Browser = Pick<Recipient, 'session' | 'captureBase'>

export class BrowserSockets {
  /** The session each signed-in socket belongs to. */
  private readonly sessions = new Map<WebSocket, string>()
  private readonly browsers = new WeakMap<TerminalChannel, Browser>()
  private readonly services

  constructor(services: {
    store: Store
    assets: AssetStore
    terminals: TerminalManager
    uploads: UploadService
    references: ReferenceService
    runtimeStatus?: (runtimeId: string) => RuntimeStatus | undefined
  }) {
    this.services = services
    services.store.on('sessions', () => this.endExpired())
  }

  serve(ws: WebSocket, request: IncomingMessage) {
    // Before anything else listens, so that it counts the authentication.
    const link = new TerminalSocket(ws, request.socket)
    const { access } = this.services.store
    authenticateWebSocket(
      ws,
      (session) => access.hasSession(session),
      (session) => {
        let captureBase: string | undefined
        try {
          captureBase = captureBaseOf(request)
        } catch {
          ws.close(1008, 'Invalid Canvas API base')
          return
        }
        this.sessions.set(ws, session)
        ws.once('close', () => this.sessions.delete(ws))
        serveTerminalChannels(
          link,
          (channel, terminalId) => this.open(channel, terminalId, { session, captureBase }),
          greet(link, request),
        )
      },
    )
  }

  /** Ends the sockets whose session ended, or outlived its time. */
  endExpired() {
    for (const [ws, session] of this.sessions) {
      if (this.services.store.access.hasSession(session)) continue
      ws.close(1008, 'Session expired')
      ws.terminate()
    }
  }

  /** The browser in control of a window, while it is signed in. */
  async recipient(terminalId: string): Promise<Recipient | undefined> {
    const { store, terminals } = this.services
    const found = await terminals.recipient(terminalId)
    const browser = found && this.browsers.get(found.channel)
    return (
      browser && {
        ...browser,
        channel: found.channel,
        isCurrent: () => store.access.hasSession(browser.session) && found.isCurrent(),
      }
    )
  }

  /** Attaches a window to a new channel. */
  private open(channel: TerminalChannel, terminalId: string, browser: Browser) {
    const { store, assets, terminals, uploads, references } = this.services
    const { session } = browser
    // A tab left open may name a runtime that is gone: it is told so, and the server goes on.
    const resolve = () => {
      const terminal = store.directory.find(terminalId)
      return terminal && store.resolveRuntime(terminal.runtimeId)
    }
    const resolved = resolve()
    if (!resolved) {
      channel.send({ type: 'status', status: 'error', error: 'Connection not found' })
      channel.close()
      return
    }
    const { connection, runtime } = resolved
    const status = this.services.runtimeStatus?.(runtime.id)
    if (status && status !== 'online') {
      channel.send({
        type: 'status',
        status: 'error',
        error:
          status === 'disconnected'
            ? 'Connection offline'
            : status === 'starting'
              ? 'Runtime is starting'
              : 'Runtime offline',
      })
      channel.close()
      return
    }
    const current = () => {
      const now = resolve()
      return !!now && connectionKey(now.connection) === connectionKey(connection)
    }
    this.browsers.set(channel, browser)
    channel.once('close', () => uploads.disconnected(channel))
    channel.on('message', (message) => {
      if (!store.access.hasSession(session)) return
      const { type, id } = message
      if (type === 'upload-begin') {
        const { files, parts } = message
        if (current())
          void uploads.begin(connection, runtime, terminalId, channel, session, {
            id,
            files,
            parts,
          })
      } else if (type === 'composer-send') {
        const { composer, version, offset } = message
        if (current())
          void sendComposer(
            store,
            assets,
            uploads,
            { terminalId, socket: channel, session },
            {
              id,
              composer,
              version,
              offset,
            },
          )
      } else if (typeof id !== 'string') return
      else if (type === 'upload-cancel') uploads.cancel(channel, id)
      else if (type === 'upload-failed') uploads.failed(channel, id)
      else if (type === 'directory-received') references.received('directory', id, channel, session)
      else if (type === 'url-received') references.received('url', id, channel, session)
    })
    channel.send({ type: 'status', status: 'connecting' })
    void terminals.connect(terminalId, channel).catch((error) => {
      channel.send({ type: 'status', status: 'error', error: error.message })
      channel.close()
    })
  }
}

/** The API base the socket's address names, if any: what is opened for this browser links there. */
function captureBaseOf({ url, headers }: IncomingMessage) {
  const bases = new URL(url!, 'http://localhost').searchParams.getAll('apiBase')
  if (bases.length > 1) throw new Error('Ambiguous Canvas API base')
  return bases[0] === undefined
    ? undefined
    : captureAddress(bases[0], headers['x-forwarded-prefix'])
}

/** Names a socket, tells its browser, and logs its life with the address it came from. */
function greet(link: TerminalSocket, request: IncomingMessage) {
  const socket = logIdentifier(randomBytes(4).toString('hex'))
  // Behind a proxy the first forwarded hop is the browser. It is only ever logged.
  const forwarded = String(request.headers['x-forwarded-for'] ?? '')
    .split(',')[0]!
    .trim()
  const address = logIdentifier(forwarded || request.socket.remoteAddress || '')
  log('link', 'socket', { socket, address, state: 'open' })
  link.send({ type: 'hello', socket, version: buildInfo.version, revision: buildInfo.revision })
  link.ws.once('close', (code) => log('link', 'socket', { socket, address, state: 'close', code }))
  return socket
}
