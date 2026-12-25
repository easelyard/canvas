import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { createServer } from 'node:net'
import { createServer as createHttpServer, type Server } from 'node:http'
import { existsSync } from 'node:fs'
import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Duplex } from 'node:stream'
import { cliArgs, machineEndpoint } from './test-cli.ts'

/** Captured commands run in POSIX process groups. */
const posix = { timeout: 15_000, skip: process.platform === 'win32' }
const httpServer = 'exec python3 -m http.server "$PORT" --bind 127.0.0.1'

async function until(check: () => boolean | Promise<boolean>, label: string | (() => string)) {
  const end = Date.now() + 6000
  while (Date.now() < end) {
    if (await check()) return
    await delay(20)
  }
  assert.fail(typeof label === 'string' ? label : label())
}
/** Resolves when nothing answers on `port` any more. */
const closed = (port: number) =>
  until(
    () =>
      fetch(`http://127.0.0.1:${port}`).then(
        () => false,
        () => true,
      ),
    `port ${port} is still served`,
  )
async function listen(server: Server | ReturnType<typeof createServer>) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return (server.address() as { port: number }).port
}
async function unusedPort() {
  await using server = createServer()
  return await listen(server)
}

/**
 * A machine whose Canvas endpoint prepares captures for one Core terminal, as the server does: the
 * header prepares and is answered `prepared`; the CLI's `ready` line starts it and is answered
 * `ready`; a `stop` action ends it.
 */
async function fixture(
  t: TestContext,
  options: { hold?: boolean; reject?: { stage: 'prepare' | 'ready'; reason: unknown } } = {},
) {
  const machine = await machineEndpoint(t)
  const { root, nativeSocket } = machine
  const id = 'x'.repeat(43),
    publicUrl = `http://127.0.0.1:31500/api/capture/${id}/`
  const children: ChildProcess[] = [],
    messages: Record<string, unknown>[] = [],
    captures: Array<{ child?: ChildProcess; peer?: Duplex; port?: number }> = []
  machine.onCommand((stream) => {
    stream.on('error', () => {})
    let bytes = ''
    const answer = (stage: 'prepare' | 'ready', reply: object) => {
      if (stream.destroyed || stream.writableEnded) return
      if (options.reject?.stage === stage)
        stream.end(
          JSON.stringify({
            ok: false,
            reason: options.reject.reason,
            message: 'PRIVATE_SERVER_ERROR\u001b[2J',
          }) + '\n',
        )
      else stream.write(JSON.stringify(reply) + '\n')
    }
    stream.on('data', (chunk: Buffer) => {
      bytes += chunk.toString()
      while (bytes.includes('\n')) {
        const at = bytes.indexOf('\n'),
          value = JSON.parse(bytes.slice(0, at)) as Record<string, unknown>
        bytes = bytes.slice(at + 1)
        messages.push(value)
        if (value.kind === 'capture') {
          const { version, runtime, nativeSocket: socket, paneId } = value
          assert.deepEqual([version, runtime, socket, paneId], [1, 'hc', nativeSocket, 't7'])
          // A fixture's runs connect in the order they were started; failed ones never connect.
          const capture = captures.find(
            (item) =>
              !item.peer && item.child!.exitCode === null && item.child!.signalCode === null,
          )!
          capture.peer = stream
          capture.port = Number(value.port)
          if (!options.hold) answer('prepare', { ok: true, state: 'prepared', id, publicUrl })
        } else answer('ready', { ok: true, state: 'ready' })
      }
    })
  })
  t.after(async () => {
    const running = children.filter((child) => child.exitCode === null && child.signalCode === null)
    await Promise.all(running.map((child) => (child.kill('SIGTERM'), once(child, 'exit'))))
  })
  const run = (args: string[], env: NodeJS.ProcessEnv = {}, command = 'capture') => {
    const capture: { child?: ChildProcess; peer?: Duplex; port?: number } = {}
    captures.push(capture)
    const child = spawn(process.execPath, cliArgs([command, ...args]), {
      cwd: root,
      env: {
        PATH: '/usr/bin:/bin',
        HOME: machine.home,
        LANG: 'C.UTF-8',
        XDG_CONFIG_HOME: machine.configDirectory,
        HC_TERMINAL_SOCKET: nativeSocket,
        HC_TERMINAL_ID: 't7',
        ...env,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    capture.child = child
    children.push(child)
    let stdout = '',
      stderr = ''
    child.stdout.setEncoding('utf8').on('data', (data) => (stdout += data))
    child.stderr.setEncoding('utf8').on('data', (data) => (stderr += data))
    const exit = once(child, 'close').then(() => child.exitCode)
    /** Waits for the web view and returns the port the application was given. */
    const ready = async () => {
      await until(
        () => stderr.includes('Web view ready'),
        () => `capture is not ready: ${stderr}`,
      )
      return capture.port!
    }
    /** Stops the capture from Canvas, as its card does. */
    const stop = async () => {
      capture.peer!.write(JSON.stringify({ action: 'stop' }) + '\n')
      assert.equal(await exit, 0)
    }
    return { child, exit, ready, stop, stdout: () => stdout, stderr: () => stderr }
  }
  const marker = join(root, 'started')
  return {
    root,
    publicUrl,
    messages,
    revoke: () => captures.findLast((item) => item.peer)!.peer!.end(),
    run,
    /** A command that leaves a trace if it is ever started. */
    traced: ['python3', '-c', `open(${JSON.stringify(marker)},'w').write('started')`],
    started: () => existsSync(marker),
    write: async (name: string, content: string) => {
      const path = join(root, name)
      await writeFile(path, content)
      return path
    },
  }
}

test(
  'capture runs the command, keeps bootstrap credentials private and stops it from Canvas',
  posix,
  async (t) => {
    const f = await fixture(t),
      port = await unusedPort(),
      bootstrap = join(f.root, 'ready.json')
    const program = await f.write(
      'web.py',
      `import http.server,os,json
s=http.server.HTTPServer(('127.0.0.1',${port}),http.server.SimpleHTTPRequestHandler)
fd=os.open(${JSON.stringify(bootstrap)},os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
with os.fdopen(fd,'w') as f:json.dump({'launchUrl':os.environ['CANVAS_CAPTURE_PUBLIC_URL']+'?token=bootstrap-fixture'},f)
print('APPLICATION_OUTPUT',flush=True)
s.serve_forever()
`,
    )
    const run = f.run([
      ...['--port', String(port), '--bootstrap-file', bootstrap, '--timeout', '5'],
      ...['--', 'python3', program],
    ])
    assert.equal(await run.ready(), port)
    assert.deepEqual(f.messages[1], {
      action: 'ready',
      bootstrapUrl: f.publicUrl + '?token=bootstrap-fixture',
    })
    assert.match(run.stdout(), /APPLICATION_OUTPUT/u)
    assert.doesNotMatch(run.stdout() + run.stderr(), /bootstrap-fixture/u)
    await run.stop()
    await closed(port)
  },
)

test('capture finds its shell command on PATH alone', posix, async (t) => {
  const f = await fixture(t),
    tools = join(f.root, 'python-only')
  await mkdir(tools)
  await symlink('/usr/bin/python3', join(tools, 'python3'))
  const run = f.run(['--timeout', '5', '-c', httpServer], { PATH: tools })
  const port = await run.ready()
  assert.deepEqual(f.messages[1], { action: 'ready' })
  await run.stop()
  await closed(port)
})

test(
  '--env values expand names only, and the command line is never evaluated',
  posix,
  async (t) => {
    const f = await fixture(t),
      observed = join(f.root, 'child.json')
    const program = await f.write(
      'web.mjs',
      `import http from 'node:http'
import fs from 'node:fs'
const { PORT, CANVAS_CAPTURE_PORT, APP_PORT, COMPOSED, LITERAL } = process.env
fs.writeFileSync(${JSON.stringify(observed)}, JSON.stringify({
  env: [PORT, CANVAS_CAPTURE_PORT, APP_PORT, COMPOSED, LITERAL], args: process.argv.slice(2) }))
http.createServer((req, res) => res.end()).listen(Number(APP_PORT), '127.0.0.1')
`,
    )
    const args = ['$PORT', '${UNDEFINED}', '$(printf no-eval)', '--help', '--port', '82']
    const run = f.run([
      ...['--env', 'APP_PORT=$PORT', '--env', 'COMPOSED=${APP_PORT}:child'],
      ...['--env', 'LITERAL=$$UNCHANGED', '--timeout', '5', process.execPath, program, ...args],
    ])
    const port = String(await run.ready())
    assert.deepEqual(JSON.parse(await readFile(observed, 'utf8')), {
      env: [port, port, port, `${port}:child`, '$UNCHANGED'],
      args,
    })
    await run.stop()
  },
)

test('invalid options fail before the command starts', async (t) => {
  const f = await fixture(t)
  for (const [options, code, message] of [
    [['--env', 'APP_PORT=${UNDEFINED}'], 1, /undefined child environment variable/u],
    [['--env', 'PORT=1'], 1, /use --port/u],
    [['--port', '0'], 2, /port/u],
    [['-c', 'exit 0'], 2, /cannot be combined/u],
  ] as const) {
    const run = f.run([...options, ...f.traced])
    assert.equal(await run.exit, code)
    assert.match(run.stderr(), message)
  }
  assert(!f.started())
})

test(
  'startup waits through 503, and an explicit probe requires 2xx at its path',
  posix,
  async (t) => {
    const f = await fixture(t),
      seen = join(f.root, 'probes')
    const program = await f.write(
      'health.mjs',
      `import http from 'node:http'
import fs from 'node:fs'
let count = 0
http.createServer((req, res) => {
  fs.appendFileSync(${JSON.stringify(seen)}, req.url + '\\n')
  res.writeHead(++count < 3 ? 503 : req.url === '/health' ? 204 : 401).end()
}).listen(Number(process.env.PORT), '127.0.0.1')
`,
    )
    const probes = async () => (await readFile(seen, 'utf8')).trim().split('\n')
    const run = f.run(['--timeout', '5', process.execPath, program])
    await run.ready()
    assert((await probes()).length >= 3)
    await run.stop()

    await writeFile(seen, '')
    const health = f.run(['--probe', '/health', '--timeout', '5', process.execPath, program])
    await health.ready()
    assert((await probes()).length >= 3)
    assert((await probes()).every((path) => path === '/health'))
    await health.stop()

    // A 401 is online for the default probe, but not for an explicit one.
    const strict = f.run(['--probe', '/', '--timeout', '0.6', process.execPath, program])
    assert.equal(await strict.exit, 1)
    assert.match(strict.stderr(), /startup deadline/u)
  },
)

test(
  'TCP and custom probes use the assigned port, silently and within the deadline',
  posix,
  async (t) => {
    const f = await fixture(t),
      ready = join(f.root, 'probe-ready')
    const program = await f.write(
      'tcp.py',
      `import os,socket,time,threading
s=socket.socket();s.bind(('127.0.0.1',int(os.environ['PORT'])));s.listen()
def publish():
 time.sleep(.25)
 open(${JSON.stringify(ready)},'w').write(str(s.getsockname()[1]))
threading.Thread(target=publish,daemon=True).start()
while True:
 c,_=s.accept();c.close()
`,
    )
    const probe = await f.write(
      'probe.py',
      `import os,sys
print('PRIVATE_PROBE_OUTPUT')
try:ready=open(${JSON.stringify(ready)}).read()
except FileNotFoundError:sys.exit(1)
sys.exit(0 if ready==os.environ['PORT']==os.environ['CANVAS_CAPTURE_PORT'] else 1)
`,
    )
    const custom = f.run([
      ...['--probe-command', `python3 ${probe}`, '--timeout', '5', 'python3', program],
    ])
    assert.equal(String(await custom.ready()), await readFile(ready, 'utf8'))
    assert.doesNotMatch(custom.stdout() + custom.stderr(), /PRIVATE_PROBE_OUTPUT/u)
    await custom.stop()

    const tcp = f.run(['--ready', 'tcp', '--timeout', '5', 'python3', program])
    await tcp.ready()
    await tcp.stop()

    const started = Date.now()
    const hung = f.run(['--probe-command', 'sleep 30', '--timeout', '0.3', 'python3', program])
    assert.equal(await hung.exit, 1)
    assert(Date.now() - started < 4000)
  },
)

// Each waits out the time a program has to exit before it is killed.
test(
  'Stop and interrupt end a server that ignores signals',
  { ...posix, timeout: 30_000 },
  async (t) => {
    const f = await fixture(t)
    const program = await f.write(
      'stubborn.py',
      `import http.server,os,signal
signal.signal(signal.SIGINT,signal.SIG_IGN)
signal.signal(signal.SIGTERM,signal.SIG_IGN)
http.server.HTTPServer(('127.0.0.1',int(os.environ['PORT'])),http.server.SimpleHTTPRequestHandler).serve_forever()
`,
    )
    // The wrapper exits at once; its child does not. Stop both at once so one grace period covers both.
    const wrapped = f.run([
      '--timeout',
      '5',
      '-c',
      `trap 'exit 0' TERM; python3 '${program}' & wait`,
    ])
    const port = await wrapped.ready()
    const direct = f.run(['--timeout', '5', 'python3', program, 'PRIVATE_ARGUMENT'])
    const second = await direct.ready()
    direct.child.kill('SIGINT')
    const stopping = wrapped.stop()
    assert.equal(await direct.exit, 130)
    assert.doesNotMatch(direct.stderr(), /PRIVATE_ARGUMENT/u)
    await stopping
    await Promise.all([closed(port), closed(second)])
  },
)

test('capture never adopts another port when its own is not served', posix, async (t) => {
  const f = await fixture(t),
    ports = join(f.root, 'port')
  const program = await f.write(
    'ignores-port.mjs',
    `import http from 'node:http'
import fs from 'node:fs'
const server = http.createServer((req, res) => res.end('owned'))
server.listen(0, '127.0.0.1', () => fs.writeFileSync(${JSON.stringify(ports)}, String(server.address().port)))
`,
  )
  const run = f.run(['--timeout', '.5', process.execPath, program])
  assert.equal(await run.exit, 1)
  assert.match(run.stderr(), /startup deadline/u)
  assert.equal(f.messages.length, 1, 'the capture never became ready')
  await closed(Number(await readFile(ports, 'utf8')))
})

test('an occupied port never starts the command', async (t) => {
  const f = await fixture(t),
    existing = createHttpServer()
  const port = await listen(existing)
  t.after(() => existing[Symbol.asyncDispose]())
  const run = f.run(['--port', String(port), '--', ...f.traced])
  assert.equal(await run.exit, 1)
  assert.match(run.stderr(), /already in use/u)
  assert(!f.started())
  assert.equal(f.messages.length, 0)
})

test('revoking a pending capture stops the command it started', posix, async (t) => {
  const f = await fixture(t),
    ended = join(f.root, 'ended')
  const program = await f.write(
    'startup.py',
    `import signal,time,sys
def stop(*_):
 open(${JSON.stringify(ended)},'w').write('closed');sys.exit(0)
signal.signal(signal.SIGTERM,stop)
print('STARTING',flush=True)
time.sleep(30)
`,
  )
  const pending = f.run(['--timeout', '5', '--', 'python3', program])
  await until(() => pending.stdout().includes('STARTING'), 'the command did not start')
  f.revoke()
  assert.equal(await pending.exit, 1)
  assert(existsSync(ended))
})

test('cancellation before Canvas prepares never launches the command', async (t) => {
  const f = await fixture(t, { hold: true })
  const run = f.run(f.traced)
  await until(() => f.messages.length === 1, 'capture never requested preparation')
  run.child.kill('SIGINT')
  await run.exit
  assert.equal(run.child.signalCode, 'SIGINT')
  assert(!f.started())
})

test('a refused capture starts nothing and prints no server text', async (t) => {
  for (const [reason, expected] of [
    ['capture-limit', /32 captured applications/u],
    ['not-attached', /no Canvas browser is showing this terminal\n {2}HC_TERMINAL_SOCKET=/u],
    ['UNTRUSTED_DETAIL', /Canvas rejected capture preparation/u],
    [{ bad: 'response' }, /Canvas rejected capture preparation/u],
  ] as const) {
    const f = await fixture(t, { reject: { stage: 'prepare', reason } })
    const run = f.run(f.traced)
    assert.equal(await run.exit, 1)
    assert.match(run.stderr(), expected)
    assert.doesNotMatch(run.stderr(), /PRIVATE_SERVER_ERROR|UNTRUSTED_DETAIL|\x1b/u)
    assert(!f.started())
  }
})

test('a capture refused when ready stops the command it owns', posix, async (t) => {
  const f = await fixture(t, { reject: { stage: 'ready', reason: 'capture-expired' } })
  const run = f.run(['--timeout', '5', '-c', httpServer])
  assert.equal(await run.exit, 1)
  assert.match(run.stderr(), /session ended before the application was ready/u)
  assert.doesNotMatch(run.stderr(), /PRIVATE_SERVER_ERROR|\x1b/u)
  await closed(Number(f.messages[0]!.port))
})

test(
  'preview serves a directory with the capture lifecycle and stays within its root',
  posix,
  async (t) => {
    const f = await fixture(t),
      site = join(f.root, 'site with spaces')
    await mkdir(join(site, 'nested'), { recursive: true })
    await mkdir(join(site, 'index-link'))
    await writeFile(join(site, 'index.html'), '<h1>Static preview</h1>')
    await writeFile(join(site, 'nested/asset.txt'), 'relative asset')
    await writeFile(join(site, 'nested/legacy.html'), '<meta charset="gbk"><p>legacy</p>')
    const outside = await f.write('outside.txt', 'outside root')
    await symlink(outside, join(site, 'outside.txt'))
    await symlink(outside, join(site, 'index-link/index.html'))
    const run = f.run([site], {}, 'preview')
    const port = await run.ready()
    const get = (path: string) => fetch(`http://127.0.0.1:${port}${path}`)
    assert.equal(f.messages[0]!.title, 'site with spaces')
    assert.deepEqual(f.messages[1], { action: 'ready', bootstrapUrl: f.publicUrl })
    const home = await get('/')
    assert.match(await home.text(), /Static preview/)
    assert.equal(home.headers.get('cache-control'), 'no-store')
    // A page without a declared charset is UTF-8, not the browser's locale; another keeps its own.
    assert.equal(home.headers.get('content-type'), 'text/html; charset=utf-8')
    assert.equal((await get('/nested/legacy.html')).headers.get('content-type'), 'text/html')
    assert.equal(await (await get('/nested/asset.txt')).text(), 'relative asset')
    assert.match(await (await get('/nested')).text(), /Directory listing/)
    for (const route of ['/outside.txt', '/index-link/', '/%2e%2e/outside.txt'])
      assert.equal((await get(route)).status, 404, route)
    await run.stop()
    await closed(port)
  },
)

test('Ctrl-C on a preview stops its web server', posix, async (t) => {
  const f = await fixture(t)
  const page = await f.write('page.html', 'page')
  for (const [command, args] of [
    ['preview', [f.root]],
    ['open', ['--preview', page]],
  ] as const) {
    const run = f.run([...args], {}, command)
    const port = await run.ready()
    run.child.kill('SIGINT')
    assert.equal(await run.exit, 130)
    await closed(port)
  }
})

test(
  'preview defaults to the current directory and refuses invalid targets before capture',
  posix,
  async (t) => {
    const f = await fixture(t)
    await f.write('index.html', 'current directory')
    for (const [command, args, message] of [
      ['preview', ['missing'], /does not exist/],
      ['preview', ['index.html'], /requires a directory/],
      ['open', ['--preview', 'https://example.test/page.html'], /not a URL/],
    ] as const) {
      const run = f.run([...args], {}, command)
      assert.notEqual(await run.exit, 0)
      assert.match(run.stderr(), message)
    }
    assert.equal(f.messages.length, 0)
    const run = f.run([], {}, 'preview')
    assert.equal(
      await (await fetch(`http://127.0.0.1:${await run.ready()}/`)).text(),
      'current directory',
    )
    await run.stop()
  },
)

test(
  'open --preview serves one file by its encoded name, within an explicit root',
  posix,
  async (t) => {
    const f = await fixture(t),
      docs = join(f.root, 'docs'),
      name = "page #1 (中文) O'Brien.md"
    await mkdir(docs)
    await mkdir(join(f.root, 'images'))
    await writeFile(join(docs, name), '# Markdown')
    await writeFile(join(f.root, 'images/one.txt'), 'adjacent resource')
    const run = f.run(['--preview', '--preview-root', f.root, join(docs, name)], {}, 'open')
    const base = `http://127.0.0.1:${await run.ready()}/`
    const path = 'docs/page%20%231%20%28%E4%B8%AD%E6%96%87%29%20O%27Brien.md'
    assert.equal(f.messages[0]!.preview, 'static')
    assert.equal(f.messages[1]!.bootstrapUrl, f.publicUrl + path)
    assert.equal(await (await fetch(base + path)).text(), '# Markdown')
    assert.equal(await (await fetch(base + 'images/one.txt')).text(), 'adjacent resource')
    await run.stop()
    await symlink(join(f.root, 'images'), join(docs, 'outside'))
    for (const target of [join(f.root, 'images/one.txt'), join(docs, 'outside/one.txt')]) {
      const invalid = f.run(['--preview', '--preview-root', docs, target], {}, 'open')
      assert.equal(await invalid.exit, 1)
      assert.match(invalid.stderr(), /inside the selected preview root/u)
    }
  },
)
