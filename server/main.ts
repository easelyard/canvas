import { randomBytes } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { createServer, type IncomingMessage } from 'node:http'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { getRequestListener } from '@hono/node-server'
import { serveCanvasStatic } from './static.ts'
import { Hono } from 'hono'
import WebSocket, { createWebSocketStream, WebSocketServer } from 'ws'
import { Store, connectionKey, type Connection, type Runtime } from './state.ts'
import { terminalMode } from './transport.ts'
import { createApp } from './app.ts'
import { AccountStore } from './account.ts'
import { CompletionReads } from './completion-reads.ts'
import { TerminalManager, type TerminalTarget } from './terminals.ts'
import { allowedOrigin, parseAllowedOrigins } from './auth.ts'
import { authenticateWebSocket } from './websocket-auth.ts'
import { serveTerminalChannels, TerminalSocket, type TerminalChannel } from './terminal-channels.ts'
import {
  followResources,
  listResources,
  runtimeSockets,
  terminalControl,
  withProgress,
} from './runtimes.ts'
import { ConnectionWatchers } from './connection-watchers.ts'
import { editorAuthority } from './connection-command.ts'
import { MAX_HEADER, OpenDownloadService } from './open-download.ts'
import { serveAssetRequest } from './cli-assets.ts'
import { AutomationService } from './automation.ts'
import { cliRefusal, cliSettingsOf } from './cli-permissions.ts'
import { AssetStore } from './assets.ts'
import { UploadService } from './uploads.ts'
import { WindowFileService } from './window-files.ts'
import { UrlForwardService } from './url-forward.ts'
import { CaptureService, serveCaptureRequest } from './capture.ts'
import { captureAddress } from './capture-address.ts'
import { OriginPreviewService } from './origin-preview.ts'
import { RecordingService } from './recording.ts'
import { LiveService } from './live.ts'
import type { CanvasNotification } from '../shared/notification.ts'
import { captureToolbarHeight, type CaptureState } from '../shared/capture.ts'
import { sendComposer } from './composer-send.ts'
import { buildInfo } from './build-info.ts'
import { announceLogging, log, watchEventLoop } from './log.ts'
import { logIdentifier } from '../shared/log-line.ts'
import { ConnectService } from './connect.ts'
import { Machines, setMachines } from './machine.ts'
import { releaseConnection } from './lifecycle.ts'
import { bundled, cliPayload } from './cli-payload.ts'
import type { Build, ReadyFrame, UpgradeFrame } from '../shared/connect.ts'
const hosts = [
  ...new Set(
    (process.env.CANVAS_HOST ?? '127.0.0.1')
      .split(',')
      .map((host) => host.trim())
      .filter(Boolean),
  ),
]
if (!hosts.length) throw new Error('CANVAS_HOST requires a listening address')
const port = Number(process.env.CANVAS_PORT ?? 3010)
const dataDir = process.env.CANVAS_DATA_DIR ?? join(homedir(), '.local/share/canvas')
const accounts = new AccountStore(dataDir)
const account = accounts.account
const store = new Store(join(dataDir, 'canvas.db'))
terminalMode.set(store.settings().terminalTheme)
store.on('terminal-theme', (mode) => terminalMode.set(mode))
const connect = new ConnectService()
const machine = new Machines({
  store,
  connect,
  host: machineHost(hosts),
  port,
  log: (event, fields) =>
    log('connection', event as Parameters<typeof log>[1], fields as Parameters<typeof log>[2]),
})
setMachines(machine)
const urlForwards = new UrlForwardService(store)
const captures = new CaptureService(store, {
  onChange: (runtimeId, windowId) => {
    void terminals.publish(runtimeId, windowId, captureState(runtimeId, windowId))
  },
})
const captureState = (runtimeId: string, windowId: string): CaptureState => ({
  type: 'capture',
  capture: captures.current(runtimeId, windowId),
})
const assets = new AssetStore(dataDir, store)
const completionReads = new CompletionReads(store)
const terminals = new TerminalManager(
  completionReads,
  (connection, windowId) => store.removeWindowReferences(connection, [windowId]),
  (runtimeId, windowId) =>
    store.normalTerminalSize(
      runtimeId,
      windowId,
      captures.current(runtimeId, windowId) ? captureToolbarHeight : 0,
    ),
  (connection, windowId) => store.markWindowRead(connection, windowId),
)
terminals.windowState({ message: (runtimeId, windowId) => captureState(runtimeId, windowId) })
const watchers = new ConnectionWatchers({
  store,
  follow: followResources,
  project: (connection, resource) =>
    completionReads.projectResources(
      connection,
      withProgress(resource, terminals.progress(connection.id)),
    ),
})
completionReads.changes.subscribe((connectionId) => watchers.refresh(connectionId))
terminals.listingChanges.subscribe((connectionId) => watchers.refresh(connectionId))
store.on('change', (normalGeometryChanged: boolean) => {
  if (normalGeometryChanged) terminals.refreshNormalSizes()
  watchers.sync()
  machine.sync()
})
// An Asset's arrival is a notice like any other: one channel says everything worth interrupting for.
store.on('asset-push', (notice: Omit<CanvasNotification, 'id'>) => terminals.announce(notice))
const recordings = new RecordingService({
  store,
  assets,
  terminals,
  directory: join(dataDir, 'recordings'),
})
void recordings.resume()
// Live streams to asciinema servers, held as a recording is: by the window, without a browser.
const live = new LiveService({ store, terminals })
// A session holding a window locks every browser's input to it, and its recording marks that.
const uploads = new UploadService(terminals)
const automation = new AutomationService({
  presence: () =>
    store.presence.list().map(({ avatar: _avatar, tab: _tab, id: _id, ...device }) => device),
  store,
  resources: listResources,
  control: terminalControl,
  terminals,
  recordings,
  live,
  follow: followResources,
})
watchers.changes.subscribe((resource) => automation.observe(resource))
const originPreviews = new OriginPreviewService(store, captures)
/** The session each terminal socket signed in with, and what each of its channels serves. */
const socketSessions = new WeakMap<WebSocket, string>()
const machineSockets = new WeakMap<WebSocket, string>()
const channels = new WeakMap<TerminalChannel, { session: string; captureBase?: string }>()
const downloads = new OpenDownloadService({
  capture: async (runtime, windowId, header, socket, recipient) =>
    serveCaptureRequest(captures, socket, header, {
      connection: store.requireRuntime(runtime.id).connection,
      runtimeId: runtime.id,
      windowId,
      session: recipient.sessionId,
      publicBase: channels.get(recipient.socket)?.captureBase,
    }),
  openUrl: (connection, url, session) => urlForwards.open(connection, url, session),
  assets: (connection, runtimeId, window, header, socket) =>
    serveAssetRequest(
      { store, files: assets, connection, runtimeId, window, automation },
      header,
      socket,
    ),
  automation: (runtime, window, header, socket) =>
    automation.serve(runtime, window, header, socket),
  refusal: (connection, kind) => cliRefusal(cliSettingsOf(store, connection), kind),
  directoryAuthority: editorAuthority,
  createUpload: (metadata) => assets.begin(metadata),
  readTemporary: (id, range) => assets.readTemporary(id, range),
  resources: listResources,
  runtimes: (connectionId) =>
    store
      .list<Runtime>('runtime')
      .filter((runtime) => runtime.connectionId === connectionId)
      .flatMap((runtime) => store.resolveRuntime(runtime.id)?.runtime ?? []),
  sockets: (runtime) => runtimeSockets(runtime),
  recipient: async (runtimeId, windowId) => {
    const recipient = await terminals.downloadRecipient(runtimeId, windowId)
    const socket = recipient?.socket
    const sessionId = socket && channels.get(socket)?.session
    return socket && sessionId && store.hasSession(sessionId)
      ? {
          socket,
          sessionId,
          isCurrent: () => store.hasSession(sessionId) && recipient!.isCurrent(),
        }
      : undefined
  },
})
const windowFiles = new WindowFileService({
  store,
  assets,
  windowName: (connectionId, windowId) => terminals.windowName(connectionId, windowId),
  registerStaged: (assetId, sessionId) => downloads.registerStaged(assetId, sessionId),
})
const allowedOrigins = parseAllowedOrigins(process.env.CANVAS_ALLOWED_ORIGINS)
const app = createApp(store, account, terminals, {
  completionReads,
  watchers,
  updateAccount: (username, password) => accounts.update(username, password),
  allowedOrigins,
  openDownload: (ticket, session) => downloads.open(ticket, session),
  previewFile: (ticket, session, publicBase) => {
    const id = downloads.stagedAssetId(ticket, session)
    return originPreviews.open(
      id ? assets.temporaryAttachment(id)?.origin : undefined,
      session,
      publicBase,
    )
  },
  closeOpenCommands: (connectionId) => {
    machine.stop(connectionId)
    // Retire the foreground, command and stream sockets together, including pending handshakes.
    for (const ws of wss.clients) if (machineSockets.get(ws) === connectionId) ws.terminate()
    releaseConnection(connectionId)
    uploads.closeConnection(connectionId)
    windowFiles.closeConnection(connectionId)
    urlForwards.closeConnection(connectionId)
    captures.closeConnection(connectionId)
    downloads.closeConnection(connectionId)
  },
  assets,
  uploads,
  windowFiles,
  recordings,
  live,
  stagedAssetId: (ticket, session) => downloads.stagedAssetId(ticket, session),
  previewOrigin: (origin, session, base) => originPreviews.open(origin, session, base),
  openUrl: (connection, url, session) => urlForwards.open(connection, url, session),
  automation,
  stopCapture: (id, session) => captures.stop(id, session),
})
app.get('/api/*', (c) => c.json({ error: 'Not found' }, 404))
app.use('*', async (c, next) => {
  c.header('X-Frame-Options', 'DENY')
  c.header('Referrer-Policy', 'same-origin')
  return next()
})
const staticDir = resolve(process.env.CANVAS_STATIC_DIR ?? join(import.meta.dirname, 'web'))
if (bundled && !(await stat(join(staticDir, 'index.html')).catch(() => undefined))?.isFile())
  console.warn(
    'Canvas Web is unavailable. Serving API only. Install @easelyard/canvas or set CANVAS_STATIC_DIR to a built frontend.',
  )
const documents = new Hono()
documents.use('/api/document/:id/*', async (c, next) => {
  if (!captures.hasStaticPreview(c.req.param('id')!)) return c.notFound()
  c.header('Referrer-Policy', 'no-referrer')
  c.header('Cache-Control', 'no-store')
  return serveCanvasStatic(staticDir, `/api/document/${c.req.param('id')}`)(c, next)
})
const documentListener = getRequestListener(documents.fetch)
app.use('*', serveCanvasStatic(staticDir))
const requestListener = getRequestListener(app.fetch)
// A command socket's first message is its whole header line, which may use the full allowance.
const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_HEADER + 64 * 1024 })
let stopping = false
/** Ends a socket whose session ended; true if it did. */
function endExpired(ws: WebSocket) {
  const session = socketSessions.get(ws)
  if (session === undefined || store.hasSession(session)) return false
  ws.close(1008, 'Session expired')
  ws.terminate()
  return true
}
store.on('sessions', () => {
  for (const ws of wss.clients) endExpired(ws)
})
const heartbeat = setInterval(() => {
  for (const ws of wss.clients) if (!endExpired(ws) && ws.readyState === 1) ws.ping()
}, 30_000)
heartbeat.unref()
/** The address machines reach this server at: loopback when bound, else the first real address. */
function machineHost(hosts: string[]) {
  const loopback = ['127.0.0.1', '::1', 'localhost']
  const chosen =
    hosts.find((host) => loopback.includes(host)) ??
    hosts.find((host) => host !== '0.0.0.0' && host !== '::') ??
    '127.0.0.1'
  // An IPv6 address is bracketed wherever it is used: a URL, an `ssh -R` forward.
  return chosen.includes(':') ? `[${chosen}]` : chosen
}

let connectBuild: Promise<Build> | undefined
const serverBuild = () =>
  (connectBuild ??= cliPayload().then(({ hash }) => ({ version: buildInfo.version, hash })))

const sameBuild = (client: Build, server: Build) =>
  client.hash ? client.hash === server.hash : !bundled

/** One `/api/connect` socket: auth, then either a foreground session, a command, or a stream. */
function serveConnectSocket(ws: WebSocket) {
  let connection: Connection | undefined
  const timer = setTimeout(() => ws.close(1008, 'Authentication required'), 5_000)
  timer.unref()
  // A protocol error here ends this machine link, never the server.
  ws.on('error', () => {})
  const receive = (data: Buffer, binary: boolean) => {
    let frame: Record<string, unknown>
    try {
      if (binary) throw new Error()
      const parsed: unknown = JSON.parse(data.toString())
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error()
      frame = parsed as Record<string, unknown>
    } catch {
      return ws.close(1008, 'Authentication required')
    }
    if (!connection) {
      if (frame.type !== 'auth' || typeof frame.token !== 'string')
        return ws.close(1008, 'Authentication required')
      connection = store.connectionForToken(frame.token)
      if (!connection) return ws.close(1008, 'Connection token rejected')
      machineSockets.set(ws, connection.id)
      timer.refresh()
      return
    }
    if (frame.type === 'stream') {
      ws.off('message', receive)
      clearTimeout(timer)
      if (typeof frame.id !== 'string' || !connect.acceptStream(connection.id, frame.id, ws))
        ws.close(1008, 'Stream rejected')
      return
    }
    if (frame.type === 'hello') {
      ws.off('message', receive)
      clearTimeout(timer)
      void hello(connection, ws, frame).catch(() => ws.close(1011, 'Canvas failed'))
      return
    }
    ws.close(1008, 'Authentication required')
  }
  ws.on('message', receive)
  ws.once('close', () => clearTimeout(timer))
}

/** A machine says what it runs: this build (a session or command), or one to replace itself with. */
async function hello(connection: Connection, ws: WebSocket, frame: Record<string, unknown>) {
  const server = await serverBuild()
  // The machine may have gone while the build was read: nothing is registered for a dead link.
  if (ws.readyState !== WebSocket.OPEN) return
  const build = frame.build as Build | undefined
  if (
    !build ||
    typeof build.version !== 'string' ||
    typeof build.hash !== 'string' ||
    !['foreground', 'command'].includes(frame.role as string)
  )
    return ws.close(1008, 'Invalid hello')
  if (!sameBuild(build, server)) {
    const upgrade: UpgradeFrame = { type: 'upgrade', server }
    ws.send(JSON.stringify(upgrade))
    const stream = await connect.offer(
      ws,
      connection.id,
      { kind: 'bundle' },
      {
        timeoutMs: 30_000,
      },
    )
    stream.end((await cliPayload()).bytes)
    return
  }
  const ready: ReadyFrame = {
    type: 'ready',
    server,
    connection: { id: connection.id, name: connection.name },
  }
  // The socket is taken over before the machine is told to speak: nothing it sends can fall
  // between the answer and its reader.
  if (frame.role === 'foreground') {
    connect.register(connection.id, ws)
    ws.send(JSON.stringify(ready))
    return
  }
  const stream = createWebSocketStream(ws, { autoDestroy: true })
  ws.send(JSON.stringify(ready))
  downloads.serve(connection, stream)
}

const upgrade = (
  request: import('node:http').IncomingMessage,
  socket: import('node:stream').Duplex,
  head: Buffer,
) => {
  if (stopping) {
    socket.write('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n')
    socket.destroy()
    return
  }
  if (
    captures.handleUpgrade(request, socket, head) ||
    urlForwards.handleUpgrade(request, socket, head)
  )
    return
  let url: URL
  try {
    url = new URL(request.url ?? '/', `http://${request.headers.host}`)
  } catch {
    socket.destroy()
    return
  }
  const connect = url.pathname === '/api/connect'
  if (!connect) {
    const origin = request.headers.origin
    if (!origin || !allowedOrigin(origin, `http://${request.headers.host}`, allowedOrigins)) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n')
      socket.destroy()
      return
    }
  }
  if (!connect && url.pathname !== '/api/terminal') {
    socket.destroy()
    return
  }
  wss.handleUpgrade(request, socket, head, (ws) => {
    if (connect) {
      serveConnectSocket(ws)
      return
    }
    // Before anything else listens, so that it counts the authentication.
    const link = new TerminalSocket(ws, socket)
    authenticateWebSocket(
      ws,
      (token) => store.hasSession(token),
      (token) => {
        let captureBase: string | undefined
        try {
          captureBase = captureAddress(url, request.headers['x-forwarded-prefix'])
        } catch {
          ws.close(1008, 'Invalid Canvas API base')
          return
        }
        socketSessions.set(ws, token)
        serveTerminalChannels(
          link,
          (channel, target) => openWindowChannel(channel, target, token, captureBase),
          logSocket(link, request),
        )
      },
    )
  })
}
/** Logs a socket's life under an identifier of its own, with the address it came from. */
function logSocket(link: TerminalSocket, request: IncomingMessage) {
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
/** Attaches a window to a channel of an authenticated socket. */
function openWindowChannel(
  channel: TerminalChannel,
  { runtimeId, spaceId, windowId }: TerminalTarget,
  session: string,
  captureBase?: string,
) {
  // A tab left open may name a runtime that is gone: it is told so, and the server goes on.
  const resolved = store.resolveRuntime(runtimeId)
  const connection = resolved?.connection
  const runtime = resolved?.runtime
  if (!connection || !runtime) {
    channel.send({ type: 'status', status: 'error', error: 'Connection not found' })
    channel.close()
    return
  }
  const current = () => {
    const now = store.resolveRuntime(runtimeId)?.connection
    return !!now && connectionKey(now) === connectionKey(connection)
  }
  channels.set(channel, { session, captureBase })
  channel.once('close', () => uploads.disconnected(channel))
  channel.on('message', (message) => {
    if (!store.hasSession(session)) return
    const id = message.id
    if (message.type === 'upload-begin') {
      if (current())
        void uploads.begin(connection, runtime, windowId, channel, session, {
          id: message.id,
          files: message.files,
          parts: message.parts,
        })
    } else if (message.type === 'composer-send') {
      if (current())
        void sendComposer(store, assets, uploads, runtimeId, windowId, channel, session, {
          id: message.id,
          composer: message.composer,
          version: message.version,
          offset: message.offset,
        })
    } else if (typeof id !== 'string') return
    else if (message.type === 'upload-cancel') uploads.cancel(channel, id)
    else if (message.type === 'upload-failed') uploads.failed(channel, id)
    else if (message.type === 'directory-received')
      downloads.directoryReceived(id, channel, session)
    else if (message.type === 'url-received') downloads.urlReceived(id, channel, session)
  })
  channel.send({ type: 'status', status: 'connecting' })
  void terminals.connect(runtime, { runtimeId, spaceId, windowId }, channel).catch((error) => {
    channel.send({ type: 'status', status: 'error', error: error.message })
    channel.close()
  })
}
announceLogging()
const eventLoop = watchEventLoop()
const servers = hosts.map((host) => {
  const server = createServer((request, response) => {
    // Public path proxies expose the API, never another site's executable UI.
    if (request.headers['x-forwarded-prefix'] && !request.url?.startsWith('/api/')) {
      response.writeHead(404).end('Not found')
      return
    }
    if (request.url?.startsWith('/api/document/')) {
      void documentListener(request, response)
      return
    }
    if (!captures.handle(request, response) && !urlForwards.handle(request, response))
      void requestListener(request, response)
  })
  server.on('upgrade', upgrade)
  server.listen(port, host, () =>
    console.log(`Canvas listening on http://${host.includes(':') ? `[${host}]` : host}:${port}`),
  )
  return server
})
// Machines connect to a server that is already listening.
machine.sync()
async function stop() {
  if (stopping) return
  stopping = true
  clearInterval(heartbeat)
  eventLoop[Symbol.dispose]()
  watchers[Symbol.dispose]()
  automation[Symbol.dispose]()
  windowFiles.close()
  await captures.close()
  await originPreviews.close()
  await urlForwards.close()
  await uploads.closeAll()
  // A stream ends before its window does, so the server is told it finished rather than lost.
  await live.close()
  // Before the windows close: a recording is saved while its window is still there to hold it.
  await recordings.close()
  await terminals.closeAll()
  await downloads.closeAll()
  await assets.close()
  machine.close()
  connect.close()
  releaseConnection()
  store.emit('close')
  wss.close()
  setTimeout(() => process.exit(0), 3000).unref()
  await Promise.all(
    servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
  )
  store.close()
  process.exit(0)
}
process.on('SIGINT', () => void stop())
process.on('SIGTERM', () => void stop())
