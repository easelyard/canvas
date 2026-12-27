import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import type { Duplex } from 'node:stream'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { randomBytes } from 'node:crypto'
import { machineEndpoint } from './test-cli.ts'
import { saveConfig } from './config.ts'

interface Header {
  terminalId?: string
  runtime: string
  nativeSocket: string
  paneId: string
  kind: 'file' | 'directory' | 'url'
  filename?: string
  size?: number
}

/** The server's end of one command socket, once it has read the request line. */
class Peer {
  readonly stream: Duplex
  readonly header: Header
  constructor(stream: Duplex, header: Header) {
    this.stream = stream
    this.header = header
  }
  send(reply: object) {
    this.stream.write(JSON.stringify(reply) + '\n')
  }
  end(reply: object) {
    this.stream.end(JSON.stringify(reply) + '\n')
  }
  accept() {
    this.send({ ok: true, state: 'transferring', transferred: 0, size: this.header.size })
  }
  /** Reads the declared bytes and reports each arrival, `pace` milliseconds after it. */
  async body(pace = 0): Promise<Buffer> {
    const size = this.header.size!
    let body = Buffer.alloc(0)
    if (size)
      for await (const chunk of this.stream.iterator({ destroyOnReturn: false })) {
        body = Buffer.concat([body, chunk])
        if (pace) await sleep(pace)
        this.send({ state: 'transferring', transferred: body.length, size })
        if (body.length >= size) break
      }
    return body
  }
}

/** One machine's Canvas endpoint, which `answer` plays, and `canvas open` run in its pane. */
async function fixture(
  t: TestContext,
  answer: (peer: Peer, copy: (pace?: number) => Promise<void>) => unknown = (_peer, copy) => copy(),
) {
  const machine = await machineEndpoint(t)
  const headers: Header[] = [],
    bodies: Buffer[] = []
  machine.onCommand(async (stream) => {
    stream.on('error', () => {})
    let line = ''
    for await (const chunk of stream.iterator({ destroyOnReturn: false })) {
      line += chunk
      if (line.includes('\n')) break
    }
    // Anything after the line would be file data sent before Canvas accepted it.
    const peer = new Peer(stream, JSON.parse(line))
    headers.push(peer.header)
    await answer(peer, async (pace) => {
      if (peer.header.kind !== 'file') return peer.end({ ok: true })
      peer.accept()
      const body = await peer.body(pace)
      bodies.push(body)
      peer.end({ ok: true, state: 'completed', transferred: body.length, size: peer.header.size })
    })
  })
  const { root, nativeSocket } = machine
  return {
    machine,
    root,
    nativeSocket,
    headers,
    bodies,
    write: (name: string, content: string | Buffer) => writeFile(join(root, name), content),
    run: (path: string, options: Parameters<typeof machine.run>[1] = {}, runtime?: 'hc') =>
      machine.run(['open', ...(runtime ? ['--origin-runtime', runtime] : []), '--', path], {
        pane: 'w1:p2',
        cwd: root,
        ...options,
      }),
  }
}

test('canvas open streams binary files with relative, Unicode and spaced names', async (t) => {
  const f = await fixture(t)
  const name = '风景 文件.bin',
    content = randomBytes(1024 * 1024 + 71)
  await f.write(name, content)
  assert.deepEqual(await f.run(name), { code: 0, stdout: '', stderr: '' })
  assert.deepEqual(f.headers, [
    {
      version: 1,
      runtime: 'herdr',
      kind: 'file',
      path: join(f.root, name),
      nativeSocket: f.nativeSocket,
      paneId: 'w1:p2',
      filename: name,
      size: content.length,
    },
  ])
  assert(f.bodies[0]!.equals(content))
})

test('canvas open transfers empty files', async (t) => {
  const f = await fixture(t)
  await f.write('empty', '')
  const result = await f.run('empty')
  assert.equal(result.code, 0, result.stderr)
  assert.equal(f.headers[0]!.size, 0)
})

test('canvas open requires a valid herdr pane identity before connecting', async (t) => {
  const f = await fixture(t)
  await f.write('file', 'must stay local')
  for (const [env, message] of [
    [{ HERDR_SOCKET_PATH: 'relative.sock' }, /`HERDR_SOCKET_PATH` is not valid/u],
    [{ HERDR_PANE_ID: '' }, /`HERDR_SOCKET_PATH` is set but `HERDR_PANE_ID` is not/u],
    [{ HERDR_PANE_ID: 'pane\ncontrol' }, /`HERDR_PANE_ID` is not valid/u],
    [{ HERDR_SOCKET_PATH: '', HERDR_PANE_ID: '' }, /No terminal found/u],
    [{ CANVAS_TERMINAL: 'w1:p1' }, /`CANVAS_TERMINAL` is not a terminal ID/u],
  ] as const) {
    const result = await f.run('file', { env })
    assert.equal(result.code, 1)
    assert.match(result.stderr, message)
  }
  assert.equal(f.machine.accepted(), 0, 'no command socket was opened')
})

test('canvas open resolves a socket alias and takes a file name with a leading dash', async (t) => {
  const f = await fixture(t)
  await writeFile(f.nativeSocket, '')
  const alias = join(f.root, 'socket-alias')
  await symlink(f.nativeSocket, alias)
  await f.write('-report.txt', 'report')
  const result = await f.run('-report.txt', { env: { HERDR_SOCKET_PATH: alias } })
  assert.equal(result.code, 0, result.stderr)
  assert.equal(f.headers[0]!.nativeSocket, f.nativeSocket)
  assert.equal(f.headers[0]!.filename, '-report.txt')
})

test('canvas open refuses what is no file, and names its terminal when no browser shows it', async (t) => {
  const f = await fixture(t, (peer) =>
    peer.end({
      ok: false,
      reason: 'not-attached',
      terminal: 'Build"\u009b31m\u202e',
      error: 'server text',
    }),
  )
  await f.write('file', 'private fixture')
  assert.match((await f.run('missing')).stderr, /file not found/u)
  assert.match((await f.run('/dev/null')).stderr, /file or directory/u)
  assert.equal(f.headers.length, 0)
  const denied = await f.run('file')
  assert.equal(denied.code, 1)
  assert.equal(
    denied.stderr.replace(/^\r?Copying[^\n]*\n/u, ''),
    'canvas: "Build\\"\\u009b31m\\u202e" is not in use in any browser. Ask the user to open it in Canvas and click in it. To keep the file instead, run `canvas assets push`.\n',
  )
})

test('a named terminal goes before the pane, and the option before the variable', async (t) => {
  const f = await fixture(t)
  await f.write('file', 'content')
  const env = { CANVAS_TERMINAL: 'cvt_aaaaaaaaaaaa' }
  assert.equal((await f.run('file', { env })).code, 0)
  const flagged = await f.machine.run(['open', '--terminal', 'CVT_BBBBBBBBBBBB', 'file'], {
    env,
    cwd: f.root,
  })
  assert.equal(flagged.code, 0, flagged.stderr)
  assert.deepEqual(
    f.headers.map(({ terminalId, paneId, nativeSocket }) => [terminalId, paneId, nativeSocket]),
    [
      ['cvt_aaaaaaaaaaaa', undefined, undefined],
      ['cvt_bbbbbbbbbbbb', undefined, undefined],
    ],
  )
})

test('canvas open sends a canonical directory path and waits for the browser', async (t) => {
  let acknowledged = false
  const f = await fixture(t, async (_peer, copy) => {
    await sleep(60)
    acknowledged = true
    await copy()
  })
  const directory = join(f.root, '目录 with spaces')
  await mkdir(directory)
  await symlink(directory, join(f.root, 'directory-link'))
  assert.deepEqual(await f.run('directory-link/.'), { code: 0, stdout: '', stderr: '' })
  assert(acknowledged)
  assert.deepEqual(f.headers, [
    {
      version: 1,
      runtime: 'herdr',
      nativeSocket: f.nativeSocket,
      paneId: 'w1:p2',
      kind: 'directory',
      path: directory,
    },
  ])
})

test('a directory or URL that is never acknowledged times out; a closed connection says so', async (t) => {
  let close = false
  const f = await fixture(t, (peer) => close && peer.stream.destroy())
  const silent = await f.run('.', { timeouts: { start: 0.1, idle: 1 } })
  assert.deepEqual([silent.code, silent.stderr], [1, 'canvas: open request timed out\n'])
  close = true
  for (const path of ['.', 'https://example.test/fixture']) {
    const closed = await f.run(path)
    assert.deepEqual([closed.code, closed.stderr], [1, 'canvas: open connection closed\n'])
  }
})

test('canvas open never retries after transfer acceptance', async (t) => {
  const f = await fixture(t, async (peer) => {
    peer.accept()
    await peer.body()
    peer.end({ ok: false })
  })
  await f.write('file', 'single download')
  assert.equal((await f.run('file')).code, 1)
  assert.equal(f.headers.length, 1)
})

test('canvas open holds file bytes until Canvas is ready and shows progress on a terminal', async (t) => {
  let early: number | undefined
  const f = await fixture(t, async (peer, copy) => {
    await sleep(100)
    early = peer.stream.readableLength
    await copy()
  })
  const content = randomBytes(256 * 1024)
  await f.write('file', content)
  const result = await f.run('file', { tty: true })
  assert.equal(result.code, 0, result.stderr)
  assert.equal(early, 0)
  assert(f.bodies[0]!.equals(content))
  assert.match(result.stderr, /100%.*\n$/u)
})

test('canvas open bounds a server that never starts accepting file bytes', async (t) => {
  const f = await fixture(t, () => {})
  await f.write('file', 'not accepted')
  const result = await f.run('file', { timeouts: { start: 0.15, idle: 1 } })
  assert.equal(result.code, 1)
  assert.match(result.stderr, /copy did not start/u)
})

test('canvas open reads cancellation while its output is backpressured', async (t) => {
  const f = await fixture(t, async (peer) => {
    peer.accept()
    await sleep(80)
    peer.send({ ok: false, state: 'cancelled', reason: 'cancelled' })
  })
  await f.write('file', randomBytes(16 * 1024 * 1024))
  const result = await f.run('file')
  assert.equal(result.code, 1)
  assert.match(result.stderr, /copy cancelled/u)
})

test('canvas open limits inactivity, not the duration of a copy', async (t) => {
  const f = await fixture(t, (_peer, copy) => copy(80))
  const content = randomBytes(512 * 1024)
  await f.write('file', content)
  const began = Date.now()
  const result = await f.run('file', { timeouts: { start: 1, idle: 0.25 } })
  assert.equal(result.code, 0, result.stderr)
  assert(Date.now() - began > 250, 'the copy took longer than its inactivity limit')
  assert(f.bodies[0]!.equals(content))
})

test('repeated status is no progress, and a missing final reply is bounded', async (t) => {
  for (const stall of [
    async (peer: Peer) => {
      peer.accept()
      while (!peer.stream.destroyed) {
        peer.send({ state: 'transferring', transferred: 0, size: peer.header.size })
        await sleep(20)
      }
    },
    async (peer: Peer) => {
      peer.accept()
      await peer.body()
    },
  ]) {
    const f = await fixture(t, stall)
    await f.write('file', randomBytes(1024 * 1024))
    const result = await f.run('file', { timeouts: { start: 1, idle: 0.2 } })
    assert.equal(result.code, 1)
    assert.match(result.stderr, /copy timed out/u)
  }
})

test('canvas open validates transfer state and byte counts before trusting a reply', async (t) => {
  let answer: (peer: Peer) => unknown
  const f = await fixture(t, (peer) => answer(peer))
  await f.write('file', 'fixture')
  const refused = async () => {
    const result = await f.run('file')
    assert.equal(result.code, 1)
    assert.match(result.stderr, /invalid copy response/u)
  }
  for (const reply of [
    { ok: true },
    { ok: true, state: 'ready', transferred: 0, size: 7 },
    { ok: true, state: 'transferring', transferred: 1, size: 7 },
  ]) {
    let sent = ''
    answer = (peer) => {
      peer.stream.on('data', (chunk) => (sent += chunk))
      peer.send(reply)
    }
    await refused()
    assert.equal(sent, '', 'an invalid reply never releases file bytes')
  }
  for (const reply of [{ ok: true }, { ok: true, state: 'completed', transferred: 6, size: 7 }]) {
    answer = async (peer) => {
      peer.accept()
      await peer.body()
      peer.end(reply)
    }
    await refused()
  }
})

test('canvas open never reflects a remote error or terminal controls', async (t) => {
  const f = await fixture(t, (peer) =>
    peer.end({ ok: false, reason: { reflectedSecret: 'never-display\u001b[2J' } }),
  )
  await f.write('file', 'fixture')
  const result = await f.run('file')
  assert.deepEqual([result.code, result.stderr], [1, 'canvas: open request rejected\n'])
})

test('without a saved connection or with a rejected token, no file leaves the machine', async (t) => {
  const f = await fixture(t)
  await f.write('file', 'must not be sent')
  await saveConfig({ ...f.machine.config, token: 'B'.repeat(43) }, f.machine.configFile)
  const rejected = await f.run('file')
  assert.equal(rejected.code, 1)
  assert.match(rejected.stderr, /Connection token rejected/u)
  await rm(f.machine.configFile)
  const unpaired = await f.run('file')
  assert.equal(unpaired.code, 1)
  assert.match(unpaired.stderr, /canvas connect pair <url>/u)
  assert.equal(f.headers.length, 0)
})

test('canvas open routes a Core terminal without falling back to an inherited TUI identity', async (t) => {
  const f = await fixture(t)
  await f.write('core.txt', 'Core 文件\n')
  const core = { HC_TERMINAL_SOCKET: f.nativeSocket, HC_TERMINAL_ID: 't7' }
  assert.equal((await f.run('core.txt', { pane: null, env: core })).code, 0)
  const ambiguous = await f.run('core.txt', { env: core })
  assert.equal(ambiguous.code, 1)
  assert.match(ambiguous.stderr, /Both herdr and Core are set/u)
  assert.equal((await f.run('core.txt', { env: core }, 'hc')).code, 0)
  const partial = await f.run('core.txt', { env: { ...core, HC_TERMINAL_SOCKET: '' } })
  assert.equal(partial.code, 1)
  assert.deepEqual(
    f.headers.map(({ runtime, paneId }) => [runtime, paneId]),
    [
      ['hc', 't7'],
      ['hc', 't7'],
    ],
  )
})
