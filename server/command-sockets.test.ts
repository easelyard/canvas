import { setImmediate as tick, setTimeout as sleep } from 'node:timers/promises'
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer as createHttpServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { duplexPair, type Duplex } from 'node:stream'
import WebSocket, { createWebSocketStream, WebSocketServer } from 'ws'
import type { Connection, RuntimeConnection } from './model.ts'
import { connectionRuntime } from './model.ts'
import { Store } from './state.ts'
import type { RuntimeSnapshot } from './runtimes.ts'
import { AssetStore } from './assets.ts'
import { createApp } from './app.ts'
import type { TerminalManager } from './terminals.ts'
import { CaptureService } from './capture.ts'
import { CommandSockets } from './command-sockets.ts'
import { DownloadService } from './downloads.ts'
import { ReferenceService, type ReferenceKind } from './references.ts'
import { readMark } from './sequence.ts'
import type { EditorAuthority } from '../shared/editor-target.ts'
import { cliArgs } from '../cli/test-cli.ts'
import { saveConfig } from '../cli/config.ts'
import { CONNECT_PATH, type ReadyFrame } from '../shared/connect.ts'
import { buildInfo } from './build-info.ts'
import { partials, storedBlobs } from './test-blobs.ts'
import { testCanvasId, testRuntimeId, testConnectionId } from './test-ids.ts'

const notRouted = (result: { code: number | null; stderr: string }, reason: RegExp) => {
  assert.equal(result.code, 1, result.stderr)
  assert.match(result.stderr, reason)
}
const connection: Connection = { id: testConnectionId(), name: 'Open', transport: 'local' }
const runtime: RuntimeConnection = connectionRuntime(connection, {
  id: testRuntimeId(),
  connectionId: connection.id,
  name: 'Herdr',
  runtime: 'herdr',
})
const topology: RuntimeSnapshot = {
  id: runtime.id,
  runtime: runtime.runtime,
  name: runtime.name,
  status: 'online' as const,
  readAt: 0,
  readSequence: 0,
  spaces: [
    {
      id: 'space',
      name: 'Space',
      terminals: [
        {
          id: 'window',
          name: 'Window',
          status: 'unknown' as const,
          panes: [
            {
              id: 'pane',
              name: 'shell',
              active: true,
              status: 'unknown' as const,
            },
          ],
        },
      ],
    },
  ],
}

class FakeWebSocket extends EventEmitter {
  readyState = 1
  messages: Record<string, unknown>[] = []
  onMessage?: (message: Record<string, unknown>) => void
  send(value: object) {
    if (this.readyState !== 1) return
    const message = JSON.parse(JSON.stringify(value))
    this.messages.push(message)
    this.onMessage?.(message)
  }
}

type FixtureOptions = {
  /** How long a copy may go without bytes, and a browser without taking a reference. */
  idleMs?: number
  referenceTimeoutMs?: number
  recipientAvailable?: boolean
  recipientWindow?: string
  uploadFailure?: 'create' | 'write' | 'complete'
  directoryAck?: boolean
  authorityOf?: () => Promise<EditorAuthority>
  urlAck?: boolean
}

async function fixture(t: TestContext, options: FixtureOptions = {}) {
  // The machine's root is canonical: the CLI names the socket it finds the way the server does.
  const root = await realpath(await mkdtemp(join(tmpdir(), 'canvas-open-service-')))
  const home = join(root, 'home'),
    config = join(root, 'config'),
    nativeSocket = join(root, 'herdr.sock')
  for (const directory of [home, config]) await mkdir(directory, { recursive: true })
  const receiver = new FakeWebSocket()
  let resourceState = topology
  const store = new Store(join(root, 'canvas.db'))
  store.saveConnection(connection)
  store.saveRuntime({
    id: runtime.id,
    connectionId: runtime.connectionId,
    name: runtime.name,
    runtime: runtime.runtime,
  })
  const assets = new AssetStore(root, store)
  const canvas = store.canvases.save({
    id: testCanvasId(),
    name: 'Files',
    nodes: [
      {
        id: 'anchor',
        type: 'terminal',
        x: 40,
        y: 50,
        width: 480,
        height: 302,
      },
    ],
  })
  store.access.addSession('authenticated-session')
  store.access.addSession('other-session')
  const observations = {
    uploadedBytes: 0,
    aborted: 0,
    finalized: 0,
    connectionCloses: 0,
    recipientWindows: [] as string[],
  }
  const begin: AssetStore['begin'] = async (metadata) => {
    if (options.uploadFailure === 'create') throw new Error('fixture staging unavailable')
    const upload = await assets.begin(metadata)
    return {
      write: async (chunk) => {
        if (options.uploadFailure === 'write') throw new Error('fixture staging disk full')
        await upload.write(chunk)
        observations.uploadedBytes += chunk.length
      },
      complete: async (context, signal) => {
        if (options.uploadFailure === 'complete') throw new Error('fixture staging commit failed')
        const result = await upload.complete(context, signal)
        observations.finalized++
        return result
      },
      abort: async () => {
        await upload.abort()
        observations.aborted++
      },
    }
  }
  const downloads = new DownloadService(
    {
      begin,
      readTemporary: (id, range) => assets.readTemporary(id, range),
      temporaryAttachment: (id) => assets.temporaryAttachment(id),
    },
    options.idleMs,
  )
  const references = new ReferenceService({
    urlForwards: {
      open: (_connection, url, session) => {
        assert.equal(session, 'authenticated-session')
        return { url: String(url), forwarded: false }
      },
    },
    authorityOf:
      options.authorityOf ?? (async () => ({ hostName: '192.0.2.10', user: 'fixture', port: 22 })),
    timeoutMs: options.referenceTimeoutMs,
  })
  const captures = new CaptureService(store)
  const commands = new CommandSockets({
    store,
    assets,
    captures,
    downloads,
    references,
    automation: undefined!,
    snapshot: async () => {
      const { at: readAt, sequence: readSequence } = readMark()
      return { ...resourceState, readAt, readSequence }
    },
    runtimeSockets: async () => [nativeSocket],
    recipient: async (terminalId) => {
      const window = store.directory.require(terminalId).nativeTabId
      observations.recipientWindows.push(window)
      return options.recipientAvailable !== false &&
        (!options.recipientWindow || options.recipientWindow === window)
        ? {
            channel: receiver as never,
            session: 'authenticated-session',
            isCurrent: () => receiver.readyState === 1,
          }
        : undefined
    },
  })
  const received = (kind: ReferenceKind, id: unknown) =>
    references.received(kind, String(id), receiver as never, 'authenticated-session')
  receiver.onMessage = (message) => {
    if (message.type === 'open-url' && options.urlAck !== false)
      queueMicrotask(() => received('url', message.id))
    if (message.type === 'open-directory' && options.directoryAck !== false)
      queueMicrotask(() => received('directory', message.id))
  }
  /** The client end of a command socket the service serves in this process. */
  const served = new Set<Duplex>()
  const serve = (target = connection): Duplex => {
    const [client, host] = duplexPair()
    served.add(client)
    served.add(host)
    client.once('close', () => served.delete(client))
    host.once('close', () => served.delete(host))
    commands.serve(target, host)
    return client
  }
  /** The machine's endpoint: command sockets authenticate, then one command is served each. */
  const connected = new Set<WebSocket>()
  const endpoint = join(root, 'connect.sock')
  const server = createHttpServer((_request, response) => response.writeHead(404).end())
  const sockets = new WebSocketServer({ server, path: CONNECT_PATH, maxPayload: 128 * 1024 })
  sockets.on('connection', (socket) => {
    connected.add(socket)
    socket.once('close', () => connected.delete(socket))
    let owner: Connection | undefined
    const timer = setTimeout(() => socket.close(1008, 'Authentication required'), 5_000)
    timer.unref()
    const receive = (data: Buffer, binary: boolean) => {
      let frame: Record<string, unknown>
      try {
        if (binary) throw new Error()
        frame = JSON.parse(data.toString())
      } catch {
        return socket.close(1008, 'Authentication required')
      }
      if (!owner) {
        if (frame.type !== 'auth' || typeof frame.token !== 'string')
          return socket.close(1008, 'Authentication required')
        owner = store.access.connectionForToken(frame.token)
        if (!owner) return socket.close(1008, 'Connection token rejected')
        timer.refresh()
        return
      }
      if (frame.type !== 'hello' || frame.role !== 'command')
        return socket.close(1008, 'Invalid hello')
      socket.off('message', receive)
      clearTimeout(timer)
      // A source CLI has no bundle hash, so every build is the server's build.
      const ready: ReadyFrame = {
        type: 'ready',
        server: { version: buildInfo.version, hash: '' },
        connection: { id: owner.id, name: owner.name },
      }
      socket.send(JSON.stringify(ready))
      commands.serve(owner, createWebSocketStream(socket, { autoDestroy: true }))
    }
    socket.on('message', receive)
    socket.once('close', () => clearTimeout(timer))
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(endpoint, () => {
      server.off('error', reject)
      resolve()
    })
  })
  const token = store.access.issueConnectionToken(connection.id)
  await saveConfig(
    { endpoint: { unix: endpoint }, token, connectionId: connection.id, name: connection.name },
    join(config, 'canvas', 'connect.json'),
  )
  const app = createApp(
    store,
    { username: 'fixture', passwordHash: 'unused' },
    {
      closeConnection: async (_id: string, afterClose?: () => Promise<void>) => {
        observations.connectionCloses++
        await afterClose?.()
      },
    } as unknown as TerminalManager,
    {
      openDownload: (ticket, session) => downloads.open(ticket, session),
      closeOpenCommands: (id) => downloads.closeConnection(id),
      assets,
    },
  )
  t.after(async () => {
    downloads.close()
    references.close()
    captures.close()
    for (const socket of connected) socket.terminate()
    await new Promise<void>((resolve) => sockets.close(() => resolve()))
    await new Promise<void>((resolve) => server.close(() => resolve()))
    for (const socket of served) socket.destroy()
    await assets.close()
    store.close()
    await rm(root, { recursive: true, force: true })
  })
  /** Runs `canvas open -- <path>` in the pane the machine's endpoint serves. */
  const run = (
    path: string,
    identity: { HERDR_SOCKET_PATH?: string; HERDR_PANE_ID?: string } = {},
  ) =>
    new Promise<{ code: number | null; stderr: string }>((resolve, reject) => {
      const child = spawn(process.execPath, cliArgs(['open', '--', path]), {
        cwd: root,
        env: {
          PATH: process.env.PATH,
          HOME: home,
          LANG: 'C.UTF-8',
          XDG_CONFIG_HOME: config,
          HERDR_SOCKET_PATH: nativeSocket,
          HERDR_PANE_ID: 'pane',
          ...identity,
        },
      })
      let stderr = ''
      child.stderr.on('data', (chunk) => (stderr += chunk))
      child.once('error', reject)
      child.once('close', (code) => resolve({ code, stderr }))
      const timer = setTimeout(() => {
        child.kill()
        reject(new Error('CLI timed out'))
      }, 10_000)
      child.once('close', () => clearTimeout(timer))
    })
  return {
    root,
    nativeSocket,
    downloads,
    references,
    receiver,
    app,
    assets,
    store,
    canvas,
    observations,
    serve,
    run,
    setResources(value: typeof topology) {
      resourceState = value
    },
  }
}

async function waitFor(check: () => boolean | Promise<boolean>, message: string) {
  for (let i = 0; i < 150; i++) {
    if (await check()) return
    await sleep(20)
  }
  assert.fail(message)
}

test('CLI web addresses reach only the controlling browser and complete on receipt', async (t) => {
  const f = await fixture(t)
  const result = await f.run('http://localhost:5173/project?q=one#section')
  assert.deepEqual(result, { code: 0, stderr: '' })
  const message = f.receiver.messages.find((message) => message.type === 'open-url')!
  assert.equal(message.url, 'http://localhost:5173/project?q=one#section')
  assert.equal(message.forwarded, false)
  assert.equal(f.observations.uploadedBytes, 0)
})

test('a URL or directory completes only on receipt by its own browser, session and kind', async (t) => {
  const f = await fixture(t, { urlAck: false, directoryAck: false })
  for (const [path, kind, other] of [
    ['https://example.test/page', 'url', 'directory'],
    [f.root, 'directory', 'url'],
  ] as const) {
    const pending = f.run(path)
    const message = () => f.receiver.messages.find((message) => message.type === `open-${kind}`)
    await waitFor(() => !!message(), `${kind} was not delivered`)
    const id = String(message()!.id),
      [browser, session] = [f.receiver as never, 'authenticated-session']
    assert.equal(f.references.received(other, id, browser, session), false)
    assert.equal(f.references.received(kind, id, new FakeWebSocket() as never, session), false)
    assert.equal(f.references.received(kind, id, browser, 'other-session'), false)
    assert.equal(f.references.received(kind, id, browser, session), true)
    assert.deepEqual(await pending, { code: 0, stderr: '' })
    assert.equal(f.references.received(kind, id, browser, session), false)
  }
})

test('an open no browser takes fails within its deadline and sends nothing', async (t) => {
  const silent = await fixture(t, { urlAck: false, directoryAck: false, referenceTimeoutMs: 60 })
  notRouted(await silent.run('https://example.test/'), /did not receive this web address/u)
  notRouted(await silent.run(silent.root), /did not receive this directory/u)
  const missing = await fixture(t, { recipientAvailable: false })
  await writeFile(join(missing.root, 'copy.txt'), 'private data')
  for (const path of ['http://localhost:5173/', '.', 'copy.txt'])
    notRouted(await missing.run(path), /no Canvas browser is showing this terminal/u)
  notRouted(await missing.run('https://user:DUMMY_PASSWORD@example.test/'), /invalid web address/u)
  assert.deepEqual(missing.receiver.messages, [])
  assert.equal(missing.observations.uploadedBytes, 0)
})

/** Opens one command socket in this process and writes a version 1 header line to it. */
async function sender(t: TestContext, f: Awaited<ReturnType<typeof fixture>>, size: number) {
  const messageMark = f.receiver.messages.length
  const socket = f.serve()
  t.after(() => socket.destroy())
  let replies = ''
  socket.on('data', (data) => (replies += data.toString()))
  socket.write(
    JSON.stringify({
      version: 1,
      kind: 'file',
      runtime: 'herdr',
      nativeSocket: f.nativeSocket,
      paneId: 'pane',
      filename: 'file.bin',
      size,
    }) + '\n',
  )
  await waitFor(() => replies.includes('"transferring"'), 'copy did not start')
  return {
    socket,
    /** The download a completed copy staged for the browser. */
    id: () =>
      String(
        f.receiver.messages.slice(messageMark).find((message) => message.type === 'download')?.id,
      ),
    responses: () =>
      replies
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line)),
  }
}

async function copyFile(f: Awaited<ReturnType<typeof fixture>>, filename: string, content: Buffer) {
  await writeFile(join(f.root, filename), content)
  const result = await f.run(filename)
  assert.equal(result.code, 0, result.stderr)
  assert.equal(result.stderr, '')
  return result
}

test('overview copy succeeds before any HTTP request and stages exact retryable bytes', async (t) => {
  const f = await fixture(t),
    content = randomBytes(1024 * 1024 + 19)
  await copyFile(f, '风景 文件.bin', content)
  assert.equal(f.observations.finalized, 1, 'CLI completion requires committed server storage')
  assert.equal(f.observations.uploadedBytes, content.length)
  const notice = f.receiver.messages.find((message) => message.type === 'download')!
  assert(notice, 'native download starts only after server staging completes')
  assert.equal(notice.originPreview, true)
  const staged = f.downloads.staged(String(notice.id), 'authenticated-session')
  assert(staged)
  assert.equal(staged.origin?.path, join(f.root, '风景 文件.bin'))
  // Kept as an Asset, it is a CLI upload of the pane's window, named as it was when read.
  const { kind, window } = staged.from
  assert.deepEqual([kind, window], ['cli', 'Window'])
  assert.equal(f.downloads.staged(String(notice.id), 'other-session'), undefined)
  assert.equal('path' in notice, false, 'browser messages never expose connection provenance')
  assert.deepEqual(
    f.receiver.messages.map((message) => message.type),
    ['download'],
    'a copy starts at once, with no browser decision',
  )
  const url = `http://canvas.test${notice.url}`
  assert.equal(
    (await f.app.request(url, { headers: { Authorization: 'Bearer other-session' } })).status,
    404,
  )
  assert.equal((await f.app.request(url)).status, 401)
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await f.app.request(url, {
      headers: { Authorization: 'Bearer authenticated-session' },
    })
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('content-length'), String(content.length))
    assert.match(response.headers.get('content-disposition')!, /filename\*=UTF-8''/u)
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), content)
  }
})

test('a staged copy previews inline as its sniffed type, sandboxed unless a PDF, for its owner only', async (t) => {
  const f = await fixture(t)
  for (const [filename, content, mime] of [
    ['photo.png', Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), 'image/png'],
    ['document.pdf', Buffer.from('%PDF-1.4\nfixture\n%%EOF\n'), 'application/pdf'],
    ['page.html', Buffer.from('<!doctype html><script>fixture</script>'), 'text/html'],
    ['binary.txt', Buffer.from([0, 255, 127, 1]), undefined],
  ] as const) {
    await copyFile(f, filename, content)
    const notice = f.receiver.messages.at(-1)!
    if (mime) assert.match(String(notice.mime), new RegExp(`^${mime}`, 'u'))
    const get = (query: string, session: string) =>
      f.app.request(`http://canvas.test${notice.url}${query}`, {
        headers: { Authorization: `Bearer ${session}` },
      })
    assert.equal((await get('?preview=1', 'other-session')).status, 404)
    const preview = await get('?preview=1', 'authenticated-session')
    assert.equal(preview.headers.get('content-type'), notice.mime)
    assert.match(preview.headers.get('content-disposition')!, /^inline;/u)
    assert.equal(preview.headers.get('x-content-type-options'), 'nosniff')
    const policy = preview.headers.get('content-security-policy')!
    assert.match(policy, /default-src 'none';/u)
    assert.equal(policy.includes('sandbox'), mime !== 'application/pdf')
    assert.deepEqual(Buffer.from(await preview.arrayBuffer()), content)
    const download = await get('?preview=1&download=1', 'authenticated-session')
    assert.match(download.headers.get('content-disposition')!, /^attachment;/u)
    assert.equal(download.headers.get('content-type'), 'application/octet-stream')
  }
})

test('directories reach only their controlling browser and do not stage file bytes', async (t) => {
  const f = await fixture(t)
  const path = join(f.root, 'Folder 空间')
  await mkdir(path)
  await writeFile(join(path, 'private.txt'), 'not uploaded')
  const result = await f.run(path)
  assert.deepEqual(result, { code: 0, stderr: '' })
  assert.equal(f.receiver.messages.length, 1)
  const message = f.receiver.messages[0]!
  assert.equal(message.type, 'open-directory')
  assert.equal(message.path, path)
  assert.deepEqual(message.authority, { hostName: '192.0.2.10', user: 'fixture', port: 22 })
  assert.equal(f.observations.uploadedBytes, 0)
})

test('directory deliveries whitelist the resolved authority and reject invalid targets before publication', async (t) => {
  const safe = await fixture(t, {
    authorityOf: async () => ({
      hostName: 'host.example',
      user: 'dev',
      port: 22,
      identityFile: '/fixture/private-key',
      secret: 'fixture-secret',
    }),
  })
  assert.equal((await safe.run(safe.root)).code, 0)
  assert.deepEqual(safe.receiver.messages[0]!.authority, {
    hostName: 'host.example',
    user: 'dev',
    port: 22,
  })
  assert(!JSON.stringify(safe.receiver.messages).includes('private-key'))
  assert(!JSON.stringify(safe.receiver.messages).includes('fixture-secret'))
  const invalid = await fixture(t, {
    authorityOf: async () => ({ hostName: 'host/invalid' }),
  })
  assert.equal((await invalid.run(invalid.root)).code, 1)
  assert.deepEqual(invalid.receiver.messages, [])
})

test('directory resolution cannot deliver after timeout or a browser disconnect', async (t) => {
  let resolveAuthority!: (value: EditorAuthority) => void
  const f = await fixture(t, {
    referenceTimeoutMs: 60,
    authorityOf: () =>
      new Promise((resolve) => {
        resolveAuthority = resolve
      }),
  })
  const running = f.run(f.root)
  await waitFor(() => !!resolveAuthority, 'resolver never started')
  f.receiver.readyState = 3
  f.receiver.emit('close')
  assert.equal((await running).code, 1)
  resolveAuthority({ hostName: '192.0.2.10' })
  await tick()
  assert.deepEqual(f.receiver.messages, [])
})

test('staging commits exactly the declared bytes without waiting for more', async (t) => {
  for (const content of [Buffer.alloc(0), Buffer.from('complete bytes')]) {
    const f = await fixture(t),
      transfer = await sender(t, f, content.length)
    await waitFor(
      () => transfer.responses().some((reply) => reply.ok === true),
      'copy never started',
    )
    if (content.length) transfer.socket.write(content)
    await waitFor(
      () => transfer.responses().some((reply) => reply.state === 'completed'),
      'copy was not finalized after the declared bytes',
    )
    assert.equal(f.observations.finalized, 1)
    assert.equal(f.observations.uploadedBytes, content.length)
    assert(
      f.receiver.messages.some((message) => message.type === 'download'),
      'the browser is told only after the bytes are committed',
    )
  }
})

test('bytes beyond the declared length fail the copy instead of extending it', async (t) => {
  const f = await fixture(t),
    transfer = await sender(t, f, 4)
  await waitFor(() => transfer.responses().some((reply) => reply.ok === true), 'copy never started')
  transfer.socket.write('three')
  await waitFor(
    () => transfer.responses().some((reply) => reply.ok === false),
    'an oversized copy was not refused',
  )
  assert.equal(transfer.responses().at(-1).reason, 'invalid-transfer')
  await waitFor(() => f.observations.aborted === 1, 'oversized staging was not aborted')
  assert.deepEqual(await partials(f.root), [])
})

test('daemon callers route only by their explicit socket and pane, never another live window', async (t) => {
  const f = await fixture(t, { recipientWindow: 'target-window' })
  const original = topology.spaces[0]!.terminals[0]!
  f.setResources({
    ...topology,
    spaces: [
      {
        ...topology.spaces[0]!,
        terminals: [
          {
            ...original,
            id: 'old-window',
            panes: [{ ...original.panes[0]!, id: 'old-pane', active: false }],
          },
          {
            ...original,
            id: 'target-window',
            panes: [{ ...original.panes[0]!, id: 'target-pane', active: true }],
          },
        ],
      },
    ],
  })
  await writeFile(join(f.root, 'report.txt'), 'scoped fixture')

  const paths = ['report.txt', '.', 'https://example.test/scoped']
  for (const path of paths) {
    notRouted(
      await f.run(path, { HERDR_PANE_ID: 'old-pane' }),
      /no Canvas browser is showing this terminal/u,
    )
    notRouted(
      await f.run(path, { HERDR_PANE_ID: 'removed-pane' }),
      /originating terminal is unavailable/u,
    )
    notRouted(
      await f.run(path, {
        HERDR_SOCKET_PATH: join(f.root, 'other-herdr.sock'),
        HERDR_PANE_ID: 'target-pane',
      }),
      /originating terminal is unavailable/u,
    )
  }
  assert.deepEqual(f.observations.recipientWindows, ['old-window', 'old-window', 'old-window'])
  assert.equal(f.observations.uploadedBytes, 0)
  assert.deepEqual(f.receiver.messages, [])

  for (const path of paths)
    assert.deepEqual(
      await f.run(path, { HERDR_SOCKET_PATH: f.nativeSocket, HERDR_PANE_ID: 'target-pane' }),
      { code: 0, stderr: '' },
    )
  assert.deepEqual(f.observations.recipientWindows, [
    'old-window',
    'old-window',
    'old-window',
    'target-window',
    'target-window',
    'target-window',
  ])
  assert.equal(f.observations.uploadedBytes, Buffer.byteLength('scoped fixture'))
  assert.equal(f.observations.finalized, 1)
  const notices = f.receiver.messages as Array<Record<string, unknown>>
  assert.equal(notices.filter((message) => message.type === 'download').length, 1)
  assert.equal(notices.filter((message) => message.type === 'open-directory').length, 1)
  assert.equal(notices.filter((message) => message.type === 'open-url').length, 1)
})

test('copy inactivity times out and removes partial staging', async (t) => {
  const f = await fixture(t, { idleMs: 70 }),
    transfer = await sender(t, f, 10)
  await waitFor(() => transfer.responses().some((reply) => reply.ok === true), 'copy never started')
  transfer.socket.write('part')
  await waitFor(
    () => transfer.responses().some((reply) => reply.ok === false),
    'stalled copy did not time out',
  )
  assert.equal(transfer.responses().at(-1).reason, 'timed-out')
  await waitFor(() => f.observations.aborted === 1, 'staging upload was not aborted')
  assert.deepEqual(await partials(f.root), [])
})

test('a started copy finishes on the server after the browser disconnects', async (t) => {
  const bound = await fixture(t),
    second = await sender(t, bound, 4)
  bound.receiver.readyState = 3
  bound.receiver.emit('close')
  second.socket.end('done')
  await waitFor(
    () => second.responses().some((reply) => reply.state === 'completed'),
    'copy did not survive browser disconnect',
  )
  assert.equal(bound.observations.finalized, 1)
  assert.equal(
    bound.receiver.messages.some((message) => message.type === 'download'),
    false,
  )
})

test('renaming a connection preserves an active copy; endpoint edits close it', async (t) => {
  const f = await fixture(t)
  const patch = (body: unknown) =>
    f.app.request(`http://canvas.test/api/connections/${connection.id}`, {
      method: 'PATCH',
      headers: {
        Host: 'canvas.test',
        Origin: 'http://canvas.test',
        Authorization: 'Bearer authenticated-session',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    })
  const transfer = await sender(t, f, 8)
  await waitFor(() => transfer.responses().some((reply) => reply.ok === true), 'copy did not start')
  transfer.socket.write('left')
  await waitFor(() => f.observations.uploadedBytes === 4, 'first copy chunk was not staged')
  assert.equal((await patch({ name: 'Renamed' })).status, 200)
  assert.equal(f.observations.connectionCloses, 0, 'a rename changes no endpoint')
  transfer.socket.end('over')
  await waitFor(
    () => transfer.responses().some((reply) => reply.state === 'completed'),
    'rename interrupted the copy',
  )
  const download = await f.downloads.open(transfer.id(), 'authenticated-session')
  assert.ok(download)
  const parts: Buffer[] = []
  for await (const chunk of download.body) parts.push(Buffer.from(chunk))
  assert.equal(Buffer.concat(parts).toString(), 'leftover')

  const interrupted = await sender(t, f, 4)
  await waitFor(
    () => interrupted.responses().some((reply) => reply.ok === true),
    'second copy did not start',
  )
  interrupted.socket.write('p')
  await waitFor(() => f.observations.uploadedBytes === 9, 'second copy chunk was not staged')
  assert.equal((await patch({ transport: 'ssh', target: 'different.invalid' })).status, 200)
  await waitFor(
    () => f.observations.aborted > 0 && interrupted.responses().some((reply) => reply.ok === false),
    'endpoint edit did not cancel the old copy',
  )
  assert.equal(f.observations.connectionCloses, 1)
  assert.equal(await f.downloads.open(interrupted.id(), 'authenticated-session'), undefined)
})

test('staging creation, write and commit failures fail the CLI and clean partial data', async (t) => {
  for (const uploadFailure of ['create', 'write', 'complete'] as const) {
    await t.test(uploadFailure, async (t) => {
      const f = await fixture(t, { uploadFailure })
      await writeFile(join(f.root, 'copy.txt'), 'copy bytes')
      const result = await f.run('copy.txt')
      assert.equal(result.code, 1)
      assert.match(result.stderr, /file transfer failed/u)
      assert.equal(
        f.receiver.messages.some((message) => message.type === 'download'),
        false,
      )
      if (uploadFailure !== 'create') {
        await waitFor(() => f.observations.aborted === 1, 'failed staging upload was not aborted')
        assert.deepEqual(await partials(f.root), [])
      }
      assert.deepEqual(await storedBlobs(f.root), [])
    })
  }
})

test('truncated and disconnected CLIs cannot publish a file', async (t) => {
  for (const abrupt of [false, true]) {
    const f = await fixture(t),
      transfer = await sender(t, f, 10)
    await waitFor(
      () => transfer.responses().some((reply) => reply.ok === true),
      'copy never started',
    )
    if (abrupt) transfer.socket.destroy()
    else transfer.socket.end('short')
    await waitFor(() => f.observations.aborted === 1, 'invalid stream did not abort staging')
    assert.equal(
      f.receiver.messages.some((message) => message.type === 'download'),
      false,
    )
    assert.deepEqual(await partials(f.root), [])
  }
})

/** Writes one header or malformed input to a fresh command socket and collects its answer. */
function ask(f: Awaited<ReturnType<typeof fixture>>, input: string) {
  return new Promise<string>((resolve, reject) => {
    const socket = f.serve()
    let reply = ''
    let settled = false
    const done = () => {
      if (settled) return
      settled = true
      socket.destroy()
      resolve(reply)
    }
    socket.on('data', (data) => (reply += data.toString()))
    socket.once('end', done)
    socket.once('close', done)
    socket.once('error', reject)
    socket.end(input)
    const timer = setTimeout(done, 2000)
    timer.unref()
  })
}

test('malformed and oversized socket headers cannot generate a file transfer', async (t) => {
  const f = await fixture(t)
  for (const input of ['null\n', '[]\n', '1\n', 'bad json\n', 'x'.repeat(4 * 1024 * 1024 + 1)]) {
    const reply = await ask(f, input)
    if (reply) assert.equal(JSON.parse(reply).ok, false, input.slice(0, 16))
  }
  assert.deepEqual(f.receiver.messages, [])
  await copyFile(f, 'still-working', Buffer.from('ok'))
})

test('file transfer headers require the current protocol and an exact native pane identity', async (t) => {
  const f = await fixture(t)
  const header = {
    version: 1,
    kind: 'file',
    runtime: 'herdr',
    nativeSocket: f.nativeSocket,
    paneId: 'pane',
    filename: 'file.bin',
    size: 0,
  }
  for (const patch of [
    { kind: undefined },
    { kind: 'unknown' },
    { version: 0 },
    { nativeSocket: join(f.root, 'other.sock') },
    { paneId: 'other:pane' },
    { paneId: '' },
  ]) {
    const reply = await ask(f, JSON.stringify({ ...header, ...patch }) + '\n')
    assert.equal(JSON.parse(reply).ok, false)
  }
  assert.deepEqual(f.receiver.messages, [])
  assert.equal(f.observations.uploadedBytes, 0)
})
