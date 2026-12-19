import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import type { Duplex } from 'node:stream'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { machineEndpoint } from './test-cli.ts'
import { saveConfig, type ConnectConfig } from './config.ts'

interface Header {
  version: number
  runtime: string
  nativeSocket: string
  paneId: string
  kind: 'file' | 'directory' | 'url'
  filename?: string
  size?: number
  path?: string
  url?: string
}

interface EndpointOptions {
  reject?: boolean
  finalReject?: boolean
  acceptDelay?: number
  rejectReason?: unknown
  startResponse?: unknown
  finalResponse?: unknown
  cancelDelay?: number
  pauseInput?: boolean
  progressDelay?: number
  neverComplete?: boolean
  repeatedProgress?: boolean
  directoryDelay?: number
  closeWithoutReply?: boolean
}

type Run = { code: number | null; stdout: string; stderr: string }

/**
 * One machine's Canvas endpoint, and `canvas open` run in its pane. The endpoint reads the one
 * command socket's header and answers as a Canvas server would: a file transfer reports progress
 * as the declared bytes arrive and commits the declared length, while a directory or web address
 * waits for the browser's acknowledgement.
 */
async function fixture(t: TestContext) {
  const machine = await machineEndpoint(t)
  const headers: Header[] = [],
    bodies: Buffer[] = []
  let options: EndpointOptions = {}
  machine.onCommand((stream: Duplex) => {
    let data = Buffer.alloc(0),
      accepted = false,
      completed = false,
      open = true,
      body = Buffer.alloc(0),
      header: Header | undefined
    const timers = new Set<NodeJS.Timeout>()
    stream.on('error', () => {
      open = false
      for (const timer of timers) clearTimeout(timer)
      timers.clear()
    })
    const later = (callback: () => void, milliseconds: number) => {
      const timer = setTimeout(() => {
        timers.delete(timer)
        callback()
      }, milliseconds)
      timer.unref()
      timers.add(timer)
    }
    const send = (message: unknown) => {
      if (open && !stream.destroyed && !stream.writableEnded)
        stream.write(JSON.stringify(message) + '\n')
    }
    const reply = (message: unknown) => {
      if (open && !stream.destroyed && !stream.writableEnded)
        stream.end(JSON.stringify(message) + '\n')
    }
    const complete = () => {
      if (completed || !header) return
      completed = true
      bodies.push(body)
      if (options.neverComplete) return
      if (options.finalReject) reply({ ok: false })
      else
        reply(
          options.finalResponse ?? {
            ok: true,
            state: 'completed',
            transferred: body.length,
            size: header.size,
          },
        )
    }
    const consume = (chunk: Buffer) => {
      body = Buffer.concat([body, chunk])
      if (!options.progressDelay)
        send({ state: 'transferring', transferred: body.length, size: header!.size })
      else {
        stream.pause()
        later(() => {
          send({ state: 'transferring', transferred: body.length, size: header!.size })
          stream.resume()
        }, options.progressDelay)
      }
      if (body.length >= header!.size!) complete()
    }
    stream.on('data', (chunk: Buffer) => {
      if (accepted) {
        consume(Buffer.from(chunk))
        return
      }
      assert.equal(header, undefined, 'no file data before download acceptance')
      data = Buffer.concat([data, chunk])
      const end = data.indexOf(10)
      if (end < 0) return
      header = JSON.parse(data.subarray(0, end).toString()) as Header
      headers.push(header)
      assert.equal(data.length, end + 1, 'the CLI waits before transferring bytes')
      if (options.closeWithoutReply) {
        stream.destroy()
        return
      }
      if (header.kind === 'directory' || header.kind === 'url') {
        if (options.neverComplete) return
        const received = () =>
          reply(
            options.reject || options.rejectReason !== undefined
              ? { ok: false, reason: options.rejectReason ?? 'not-attached' }
              : { ok: true },
          )
        if (options.directoryDelay) later(received, options.directoryDelay)
        else received()
        return
      }
      const accept = () => {
        if (options.reject || options.rejectReason !== undefined) {
          reply({
            ok: false,
            reason: options.rejectReason ?? 'not-attached',
            error: 'No active browser',
          })
          return
        }
        accepted = true
        send(
          options.startResponse ?? {
            ok: true,
            state: 'transferring',
            transferred: 0,
            size: header!.size,
          },
        )
        if (options.pauseInput) stream.pause()
        if (options.cancelDelay !== undefined)
          later(
            () => send({ ok: false, state: 'cancelled', reason: 'cancelled' }),
            options.cancelDelay,
          )
        if (options.repeatedProgress) {
          const repeat = () => {
            if (!stream.destroyed) {
              send({ state: 'transferring', transferred: 0, size: header!.size })
              later(repeat, 20)
            }
          }
          repeat()
        }
        if (header!.size === 0) complete()
      }
      if (options.acceptDelay !== undefined) {
        send({ state: 'offered', transferred: 0, size: header!.size })
        later(accept, options.acceptDelay)
      } else accept()
    })
    stream.once('close', () => {
      open = false
      for (const timer of timers) clearTimeout(timer)
      timers.clear()
    })
  })
  const run = (
    path: string,
    extra: NodeJS.ProcessEnv = {},
    timeouts?: { start: number; idle: number },
    tty = false,
    runtime?: 'hc' | 'herdr',
  ): Promise<Run> =>
    machine.run(['open', ...(runtime ? ['--origin-runtime', runtime] : []), '--', path], {
      env: extra,
      pane: 'w1:p2',
      cwd: machine.root,
      ...(timeouts ? { timeouts } : {}),
      ...(tty ? { tty: true } : {}),
    })
  const inspect = (configuration: EndpointOptions = {}) => {
    options = configuration
    return { headers, bodies }
  }
  return {
    root: machine.root,
    work: machine.work,
    machine,
    nativeSocket: machine.nativeSocket,
    headers,
    bodies,
    inspect,
    run,
    /** Rewrites the saved connection, for a run that has to fail before it reaches Canvas. */
    setConfig: (config: ConnectConfig) => saveConfig(config, machine.configFile),
    config: machine.config,
  }
}

const routingError = (nativeSocket: string, message: string, pane = 'w1:p2') =>
  `canvas: ${message}\n  HERDR_SOCKET_PATH=${JSON.stringify(nativeSocket)} HERDR_PANE_ID=${JSON.stringify(pane)}\n`

test('canvas open streams binary files with relative, Unicode and spaced names', async (t) => {
  const f = await fixture(t)
  const endpoint = f.inspect()
  const name = '风景 文件.bin',
    content = randomBytes(1024 * 1024 + 71)
  await writeFile(join(f.root, name), content)
  const result = await f.run(name)
  assert.deepEqual(result, { code: 0, stdout: '', stderr: '' })
  assert.deepEqual(endpoint.headers, [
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
  assert.equal(endpoint.bodies.length, 1)
  assert(endpoint.bodies[0]!.equals(content), 'download preserves every byte')
})

test('canvas open transfers empty files from its herdr pane', async (t) => {
  const f = await fixture(t)
  const endpoint = f.inspect()
  await writeFile(join(f.root, 'empty'), '')
  const result = await f.run('empty')
  assert.equal(result.code, 0, result.stderr)
  assert.equal(endpoint.headers[0]!.paneId, 'w1:p2')
  assert.equal(endpoint.headers[0]!.size, 0)
  assert.equal(endpoint.bodies[0]!.length, 0)
})

test('canvas open requires a valid herdr pane identity before connecting', async (t) => {
  const f = await fixture(t),
    endpoint = f.inspect()
  await writeFile(join(f.root, 'file'), 'must stay local')
  for (const environment of [
    { HERDR_SOCKET_PATH: '', HERDR_PANE_ID: '' },
    { HERDR_SOCKET_PATH: 'relative.sock' },
    { HERDR_PANE_ID: '' },
    { HERDR_PANE_ID: 'pane\ncontrol' },
  ]) {
    const result = await f.run('file', environment)
    assert.equal(result.code, 1)
    assert.equal(result.stderr, 'canvas: run this command inside a connected terminal\n')
  }
  assert.equal(endpoint.headers.length, 0)
  assert.equal(f.machine.accepted(), 0, 'no command socket was opened')
})

test('canvas open canonicalizes native socket aliases and preserves leading-dash file names', async (t) => {
  const f = await fixture(t),
    endpoint = f.inspect()
  await writeFile(f.nativeSocket, '')
  const alias = join(f.root, 'socket-alias')
  await symlink(f.nativeSocket, alias)
  await writeFile(join(f.root, '-report.txt'), 'report')
  const result = await f.run('-report.txt', { HERDR_SOCKET_PATH: alias })
  assert.equal(result.code, 0, result.stderr)
  assert.equal(endpoint.headers[0]!.nativeSocket, f.nativeSocket)
  assert.equal(endpoint.headers[0]!.filename, '-report.txt')
})

test('canvas open rejects nonfiles and reports unavailable recipients without sending file data', async (t) => {
  const f = await fixture(t),
    endpoint = f.inspect({ reject: true })
  await writeFile(join(f.root, 'file'), 'private fixture')
  const noFile = await f.run('missing')
  assert.equal(noFile.code, 1)
  assert.match(noFile.stderr, /file not found/u)
  const nonFile = await f.run('/dev/null')
  assert.equal(nonFile.code, 1)
  assert.match(nonFile.stderr, /file or directory/u)
  assert.equal(endpoint.headers.length, 0)
  const denied = await f.run('file')
  assert.equal(denied.code, 1)
  assert.equal(
    denied.stderr,
    routingError(
      f.nativeSocket,
      'no Canvas browser is showing this terminal; run canvas assets push to keep the file instead',
    ),
  )
  assert.equal(denied.stdout, '')
  assert.equal(endpoint.bodies.length, 0)
  assert.equal(endpoint.headers.length, 1)
})

test('canvas open sends a canonical directory path without copying its contents', async (t) => {
  const f = await fixture(t),
    endpoint = f.inspect({ directoryDelay: 60 })
  const directory = join(f.root, '目录 with spaces')
  await mkdir(directory)
  await writeFile(join(directory, 'must-not-transfer.txt'), 'private fixture')
  await symlink(directory, join(f.root, 'directory-link'))
  const began = Date.now()
  const result = await f.run('directory-link/.')
  assert.deepEqual(result, { code: 0, stdout: '', stderr: '' })
  assert(Date.now() - began >= 60, 'success waits for the browser acknowledgement')
  assert.deepEqual(endpoint.headers, [
    {
      version: 1,
      runtime: 'herdr',
      nativeSocket: f.nativeSocket,
      paneId: 'w1:p2',
      kind: 'directory',
      path: directory,
    },
  ])
  assert.deepEqual(endpoint.bodies, [])
})

test('canvas open directories fail promptly without a controlling browser and bound missing acknowledgements', async (t) => {
  const f = await fixture(t)
  f.inspect({ rejectReason: 'not-attached' })
  const rejected = await f.run('.')
  assert.equal(rejected.code, 1)
  assert.equal(
    rejected.stderr,
    routingError(f.nativeSocket, 'no Canvas browser is showing this terminal'),
  )
  f.inspect({ neverComplete: true })
  const timedOut = await f.run('.', {}, { start: 0.1, idle: 1 })
  assert.equal(timedOut.code, 1)
  assert.equal(timedOut.stderr, 'canvas: open request timed out\n')
})

test('canvas open never retries after transfer acceptance', async (t) => {
  const f = await fixture(t),
    endpoint = f.inspect({ finalReject: true })
  await writeFile(join(f.root, 'file'), 'single download')
  const rejected = await f.run('file')
  assert.equal(rejected.code, 1)
  assert.equal(endpoint.bodies.length, 1)
  assert(endpoint.bodies[0]!.equals(Buffer.from('single download')))
  assert.equal(endpoint.headers.length, 1)
})

test('canvas open waits for server readiness before sending file bytes', async (t) => {
  const f = await fixture(t),
    endpoint = f.inspect({ acceptDelay: 180 })
  const content = randomBytes(256 * 1024)
  await writeFile(join(f.root, 'file'), content)
  const result = await f.run('file')
  assert.equal(result.code, 0, result.stderr)
  assert.equal(endpoint.bodies.length, 1)
  assert(endpoint.bodies[0]!.equals(content))
})

test('canvas open exits promptly when the server rejects the copy', async (t) => {
  const f = await fixture(t),
    endpoint = f.inspect({ acceptDelay: 100, rejectReason: 'cancelled' })
  await writeFile(join(f.root, 'file'), randomBytes(1024 * 1024))
  const result = await f.run('file')
  assert.equal(result.code, 1)
  assert.match(result.stderr, /copy cancelled/u)
  assert.equal(endpoint.bodies.length, 0, 'no file bytes were sent after rejection')
})

test('canvas open bounds a server that never starts accepting file bytes', async (t) => {
  const f = await fixture(t),
    endpoint = f.inspect({ acceptDelay: 500 })
  await writeFile(join(f.root, 'file'), 'not accepted')
  const result = await f.run('file', {}, { start: 0.15, idle: 1 })
  assert.equal(result.code, 1)
  assert.match(result.stderr, /copy did not start/u)
  assert.equal(endpoint.bodies.length, 0)
})

test('canvas open reads cancellation while its output is backpressured', async (t) => {
  const f = await fixture(t)
  f.inspect({ pauseInput: true, cancelDelay: 80 })
  await writeFile(join(f.root, 'file'), randomBytes(16 * 1024 * 1024))
  const began = Date.now()
  const result = await f.run('file')
  assert.equal(result.code, 1)
  assert.match(result.stderr, /copy cancelled/u)
  assert(Date.now() - began < 2000, 'cancel is not blocked behind pending file data')
})

test('canvas open uses reported byte progress instead of a total file duration limit', async (t) => {
  const f = await fixture(t),
    endpoint = f.inspect({ progressDelay: 80 })
  const content = randomBytes(512 * 1024)
  await writeFile(join(f.root, 'file'), content)
  const began = Date.now()
  const result = await f.run('file', {}, { start: 1, idle: 0.25 })
  assert.equal(result.code, 0, result.stderr)
  assert(Date.now() - began > 250, 'transfer duration exceeds its inactivity interval')
  assert(endpoint.bodies[0]!.equals(content))
})

test('canvas open does not count repeated status messages as download progress', async (t) => {
  const f = await fixture(t)
  f.inspect({ pauseInput: true, repeatedProgress: true })
  await writeFile(join(f.root, 'file'), randomBytes(1024 * 1024))
  const result = await f.run('file', {}, { start: 1, idle: 0.2 })
  assert.equal(result.code, 1)
  assert.match(result.stderr, /copy timed out/u)
})

test('canvas open bounds a missing final acknowledgement', async (t) => {
  const f = await fixture(t),
    endpoint = f.inspect({ neverComplete: true })
  await writeFile(join(f.root, 'file'), 'all bytes sent')
  const result = await f.run('file', {}, { start: 1, idle: 0.2 })
  assert.equal(result.code, 1)
  assert.match(result.stderr, /copy timed out/u)
  assert(endpoint.bodies[0]!.equals(Buffer.from('all bytes sent')))
})

test('canvas open validates transfer state and byte counts before accepting acknowledgements', async (t) => {
  for (const response of [
    { ok: true },
    { ok: true, state: 'ready', transferred: 0, size: 7 },
    { ok: true, state: 'transferring', transferred: 1, size: 7 },
  ]) {
    await t.test(JSON.stringify(response), async (t) => {
      const f = await fixture(t),
        endpoint = f.inspect({ startResponse: response })
      await writeFile(join(f.root, 'file'), 'fixture')
      const result = await f.run('file')
      assert.equal(result.code, 1)
      assert.match(result.stderr, /invalid copy response/u)
      assert(
        endpoint.bodies.every((body) => body.length === 0),
        'invalid acknowledgement never releases file bytes',
      )
    })
  }
  for (const response of [
    { ok: true },
    { ok: true, state: 'completed', transferred: 6, size: 7 },
  ]) {
    await t.test(JSON.stringify(response), async (t) => {
      const f = await fixture(t)
      f.inspect({ finalResponse: response })
      await writeFile(join(f.root, 'file'), 'fixture')
      const result = await f.run('file')
      assert.equal(result.code, 1)
      assert.match(result.stderr, /invalid copy response/u)
    })
  }
})

test('canvas open never reflects a remote error or terminal controls', async (t) => {
  const f = await fixture(t)
  f.inspect({ rejectReason: { reflectedSecret: 'never-display\u001b[2J' } })
  await writeFile(join(f.root, 'file'), 'fixture')
  const result = await f.run('file')
  assert.equal(result.code, 1)
  assert.equal(result.stderr, 'canvas: open request rejected\n')
})

test('canvas open without a saved connection says how to pair this machine', async (t) => {
  const f = await fixture(t)
  await rm(f.machine.configFile)
  await writeFile(join(f.root, 'file'), 'fixture')
  const result = await f.run('file')
  assert.equal(result.code, 1)
  assert.equal(
    result.stderr,
    'canvas: This machine is not connected to Canvas; run `canvas connect pair <url>`\n',
  )
  assert.equal(f.machine.accepted(), 0)
})

test('a rejected connection token is refused before any file data', async (t) => {
  const f = await fixture(t),
    endpoint = f.inspect()
  await writeFile(join(f.root, 'file'), 'must not be sent')
  await f.setConfig({ ...f.config, token: 'B'.repeat(43) })
  const result = await f.run('file')
  assert.equal(result.code, 1)
  assert.equal(
    result.stderr,
    'canvas: Canvas rejected this connection: Connection token rejected\n',
  )
  assert.equal(endpoint.headers.length, 0)
  assert.equal(endpoint.bodies.length, 0)
})

test('routing diagnostics quote inherited identities instead of rendering terminal controls', async (t) => {
  const f = await fixture(t)
  f.inspect({ rejectReason: 'not-attached' })
  await writeFile(join(f.root, 'file'), 'fixture')
  const pane = 'pane"\u009b31m‮'
  const result = await f.run('file', { HERDR_PANE_ID: pane })
  assert.equal(result.code, 1)
  assert(result.stderr.includes('HERDR_PANE_ID="pane\\"\\u009b31m\\u202e"'))
  assert(!result.stderr.includes('\u009b'))
  assert(!result.stderr.includes('‮'))
  assert(!result.stderr.includes('No active browser'))
})

test('canvas open bounds a transfer that stops reporting progress', async (t) => {
  const f = await fixture(t)
  f.inspect({ pauseInput: true })
  await writeFile(join(f.root, 'file'), randomBytes(4 * 1024 * 1024))
  const began = Date.now()
  const result = await f.run('file', {}, { start: 1, idle: 0.2 })
  assert.equal(result.code, 1)
  assert.match(result.stderr, /copy timed out/u)
  assert(Date.now() - began < 2000, 'stall timeout is finite')
})

test('canvas open displays server copy progress only on a terminal', async (t) => {
  const f = await fixture(t)
  f.inspect({ acceptDelay: 30 })
  await writeFile(join(f.root, 'file'), randomBytes(32 * 1024))
  const result = await f.run('file', {}, undefined, true)
  assert.equal(result.code, 0, result.stderr)
  assert.match(result.stderr, /Copying to Canvas/u)
  assert.match(result.stderr, /100%/u)
  assert(result.stderr.endsWith('\n'))
})

test('directory and URL peer closure is immediate and distinct from a timeout', async (t) => {
  const f = await fixture(t)
  f.inspect({ closeWithoutReply: true })
  for (const path of ['.', 'https://example.test/fixture']) {
    const start = Date.now()
    assert.deepEqual(await f.run(path), {
      code: 1,
      stdout: '',
      stderr: 'canvas: open connection closed\n',
    })
    assert(Date.now() - start < 2000)
  }
})

test('canvas open routes core terminal identity without falling back to inherited TUI identity', async (t) => {
  const f = await fixture(t),
    endpoint = f.inspect()
  const content = Buffer.from('Core 文件\n')
  await writeFile(join(f.root, 'core.txt'), content)
  const result = await f.run('core.txt', {
    HERDR_SOCKET_PATH: '',
    HERDR_PANE_ID: '',
    HC_TERMINAL_SOCKET: f.nativeSocket,
    HC_TERMINAL_ID: 't7',
  })
  assert.equal(result.code, 0, result.stderr)
  assert.equal(endpoint.headers[0]!.paneId, 't7')
  assert.equal(endpoint.headers[0]!.runtime, 'hc')
  assert(endpoint.bodies[0]!.equals(content))
  const ambiguous = await f.run('core.txt', {
    HC_TERMINAL_SOCKET: f.nativeSocket,
    HC_TERMINAL_ID: 't7',
  })
  assert.equal(ambiguous.code, 1)
  assert.match(ambiguous.stderr, /both Core and TUI identities/u)
  const explicit = await f.run(
    'core.txt',
    { HC_TERMINAL_SOCKET: f.nativeSocket, HC_TERMINAL_ID: 't8' },
    undefined,
    false,
    'hc',
  )
  assert.equal(explicit.code, 0, explicit.stderr)
  assert.equal(endpoint.headers.at(-1)!.paneId, 't8')
  const invalid = await f.run('core.txt', { HC_TERMINAL_ID: 't7', HC_TERMINAL_SOCKET: '' })
  assert.equal(invalid.code, 1)
  assert.equal(
    endpoint.headers.length,
    2,
    'partial core identity cannot fall back to a different TUI pane',
  )
})
