import { stat } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import type { Duplex } from 'node:stream'
import { getRequestListener } from '@hono/node-server'
import { Hono } from 'hono'
import { WebSocketServer, type WebSocket } from 'ws'
import { CanvasError } from '../cli/errors.ts'
import { captureToolbarHeight, type CaptureState } from '../shared/capture.ts'
import type { CanvasNotification } from '../shared/notification.ts'
import { AccountStore } from './account.ts'
import { createApp } from './app.ts'
import { AssetStore } from './assets.ts'
import { allowedOrigin, parseAllowedOrigins, parseAllowedTransports } from './auth.ts'
import { AutomationService } from './automation/service.ts'
import { BrowserSockets } from './browser-sockets.ts'
import { CaptureService } from './capture.ts'
import { bundled } from './cli-payload.ts'
import { CommandSockets, MAX_HEADER } from './command-sockets.ts'
import { CompletionReads } from './completion-reads.ts'
import { ConnectService } from './connect.ts'
import { ConnectionWatchers } from './connection-watchers.ts'
import { DownloadService } from './downloads.ts'
import { refuseUpgrade } from './http-proxy.ts'
import { releaseConnection } from './lifecycle.ts'
import { authority, listenHosts, listenPort, machineHost } from './listen.ts'
import { LiveService } from './live.ts'
import { announceLogging, log, watchEventLoop } from './log.ts'
import { MachineSockets } from './machine-sockets.ts'
import { Machines, setMachines } from './machine.ts'
import { OriginPreviewService } from './origin-preview.ts'
import { RecordingService } from './recording.ts'
import { ReferenceService } from './references.ts'
import { followTopology, runtimeSockets, snapshot, terminalControl } from './runtimes.ts'
import { disconnectConnection, wakeConnection } from './runtime-follow.ts'
import { Store } from './state.ts'
import { serveCanvasStatic } from './static.ts'
import { TerminalManager } from './terminals.ts'
import { terminalMode } from './transport.ts'
import { UploadService } from './uploads.ts'
import { UrlForwardService } from './url-forward.ts'
import { WindowFileService } from './window-files.ts'

const hosts = listenHosts()
const port = listenPort()
const dataDir = process.env.CANVAS_DATA_DIR ?? join(homedir(), '.local/share/canvas')
const allowedOrigins = parseAllowedOrigins(process.env.CANVAS_ALLOWED_ORIGINS)
const allowedTransports = parseAllowedTransports(process.env.CANVAS_ALLOWED_TRANSPORTS)
// Before the account: a refused start must not create auth.json or announce an account.
const store = new Store(join(dataDir, 'canvas.db'), allowedTransports)
const accounts = new AccountStore(dataDir)
terminalMode.set(store.settings().terminalTheme)
store.on('terminal-theme', (mode) => terminalMode.set(mode))
const connect = new ConnectService()
const machines = new Machines({
  store,
  connect,
  host: machineHost(hosts),
  port,
  log: (event, fields) =>
    log('connection', event as Parameters<typeof log>[1], fields as Parameters<typeof log>[2]),
})
setMachines(machines)
const urlForwards = new UrlForwardService(store)
const captures = new CaptureService(store, {
  onChange: (terminalId) => {
    void terminals.publish(terminalId, captureState(terminalId))
  },
})
const captureState = (terminalId: string): CaptureState => ({
  type: 'capture',
  capture: captures.current(terminalId),
})
const assets = new AssetStore(dataDir, store)
const completionReads = new CompletionReads(store)
const terminals = new TerminalManager({
  store,
  reads: completionReads,
  normalSize: (id) =>
    store.canvases.normalTerminalSize(id, captures.current(id) ? captureToolbarHeight : 0),
})
terminals.windowState({ message: captureState })
const watchers = new ConnectionWatchers({
  store,
  progress: (id) => terminals.progress(id),
  follow: followTopology,
  project: (connection, listing) => completionReads.projectTopology(connection, listing),
})
completionReads.changes.subscribe((connectionId) => watchers.refresh(connectionId))
terminals.listingChanges.subscribe((connectionId) => watchers.refresh(connectionId))
connect.statusChanges.subscribe(({ connectionId, online }) => {
  if (online) {
    wakeConnection(connectionId)
  } else {
    watchers.connectionOffline(connectionId)
    disconnectConnection(connectionId)
    terminals.abortConnection(connectionId)
  }
})
watchers.changes.subscribe((listing) => {
  if (listing.status !== 'online') terminals.abortRuntime(listing.id)
})
store.on('change', (normalGeometryChanged: boolean) => {
  if (normalGeometryChanged) terminals.refreshNormalSizes()
  watchers.sync()
  machines.sync()
})
// An Asset's arrival is a notice like any other: one channel says everything worth interrupting for.
store.on('asset-push', (notice: Omit<CanvasNotification, 'id'>) => terminals.announce(notice))
const recordings: RecordingService = new RecordingService({
  store,
  assets,
  terminals,
  streamed: (terminalId) => !!live.current(terminalId),
  directory: join(dataDir, 'recordings'),
})
// Live streams to asciinema servers, held as a recording is: by the window, without a browser.
const live = new LiveService({
  store,
  terminals,
  recorded: (terminalId) => !!recordings.current(terminalId),
})
const uploads = new UploadService(terminals, store)
// A session holding a window locks every browser's input to it, and its recording marks that.
const automation = new AutomationService({
  store,
  snapshot,
  control: terminalControl,
  terminals,
  recordings,
  live,
  follow: followTopology,
})
const originPreviews = new OriginPreviewService(store, captures)
const downloads = new DownloadService(assets)
const references = new ReferenceService({ urlForwards })
const browsers = new BrowserSockets({
  store,
  assets,
  terminals,
  uploads,
  references,
  runtimeStatus: (id) => watchers.statusOf(id),
})
const commands = new CommandSockets({
  store,
  assets,
  automation,
  browsers,
  captures,
  downloads,
  references,
  online: (connectionId) => connect.online(connectionId),
  snapshot,
  runtimeSockets,
})
const machineSockets = new MachineSockets({ store, connect, commands })
const windowFiles = new WindowFileService({ store, assets, terminals, downloads })
const app = createApp({
  store,
  accounts,
  allowedOrigins,
  assets,
  automation,
  captures,
  completionReads,
  downloads,
  live,
  originPreviews,
  recordings,
  terminals,
  uploads,
  urlForwards,
  watchers,
  windowFiles,
  closeConnection(id) {
    machines.stop(id)
    // Retire the foreground, command and stream sockets together, including pending handshakes.
    machineSockets.closeConnection(id)
    releaseConnection(id)
    uploads.closeConnection(id)
    windowFiles.closeConnection(id)
    urlForwards.closeConnection(id)
    captures.closeConnection(id)
    downloads.closeConnection(id)
    references.closeConnection(id)
  },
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
const heartbeat = setInterval(() => {
  browsers.endExpired()
  for (const ws of wss.clients) if (ws.readyState === 1) ws.ping()
}, 30_000)
heartbeat.unref()
function upgrade(request: IncomingMessage, socket: Duplex, head: Buffer) {
  if (stopping) {
    refuseUpgrade(socket, '503 Service Unavailable')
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
  const accept = (serve: (ws: WebSocket) => void) => wss.handleUpgrade(request, socket, head, serve)
  if (url.pathname === '/api/connect') return accept((ws) => machineSockets.serve(ws))
  const { origin, host } = request.headers
  if (!origin || !allowedOrigin(origin, `http://${host}`, allowedOrigins))
    return refuseUpgrade(socket, '401 Unauthorized')
  if (url.pathname === '/api/terminal') accept((ws) => browsers.serve(ws, request))
  else socket.destroy()
}

announceLogging()
const eventLoop = watchEventLoop()
// Before anyone can start a stream of a window whose dashcam goes on.
await recordings.resume()
// A request body may stream for as long as an upload takes; the headers still arrive in time.
async function listenOn(host: string): Promise<Server> {
  const server = createServer({ requestTimeout: 0 }, (request, response) => {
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
  const failed = (error: NodeJS.ErrnoException) =>
    new CanvasError(
      `Canvas cannot listen on ${authority(host, port)}: ${error.code === 'EADDRINUSE' ? 'the address is already in use' : error.message}`,
    )
  await new Promise<void>((resolve, reject) => {
    const onError = (error: NodeJS.ErrnoException) => reject(failed(error))
    server.once('error', onError)
    server.listen(port, host, () => {
      server.off('error', onError)
      console.log(`Canvas listening on http://${authority(host, port)}`)
      resolve()
    })
  })
  return server
}
const servers: Server[] = []
try {
  for (const host of hosts) servers.push(await listenOn(host))
} catch (error) {
  for (const server of servers) server.close()
  throw error
}
// Machines connect to a server that is already listening.
machines.sync()
async function stop() {
  if (stopping) return
  stopping = true
  let forceExit: ReturnType<typeof setTimeout> | undefined
  try {
    clearInterval(heartbeat)
    eventLoop[Symbol.dispose]()
    watchers[Symbol.dispose]()
    automation[Symbol.dispose]()
    windowFiles.close()
    captures.close()
    originPreviews.close()
    urlForwards.close()
    await uploads.closeAll()
    // A stream ends before its window does, so the server is told it finished rather than lost.
    await live.close()
    // Before the windows close: a recording is saved while its window is still there to hold it.
    await recordings.close()
    await terminals.closeAll()
    downloads.close()
    references.close()
    await assets.close()
    machines.close()
    connect.close()
    releaseConnection()
    store.emit('close')
    for (const client of wss.clients) client.close(1001, 'Server stopping')
    wss.close()
    forceExit = setTimeout(() => {
      store.close()
      process.exit(0)
    }, 3000)
    forceExit.unref()
    const closed = Promise.all(
      servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
    )
    for (const server of servers) server.closeIdleConnections()
    await closed
  } finally {
    clearTimeout(forceExit)
    store.close()
  }
  process.exit(0)
}
process.on('SIGINT', () => void stop())
process.on('SIGTERM', () => void stop())
