import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { cliArgs, cliEntry } from './test-cli.ts'

/**
 * A Canvas bridge that answers each `canvas automation` request with the lines a test gives it,
 * and the CLI run in a herdr pane beside it.
 */
async function fixture(t: TestContext, answer: (header: Record<string, unknown>) => unknown[]) {
  const root = await mkdtemp(join(tmpdir(), 'cv-automation-cli-'))
  const registry = join(root, 'bridges')
  await mkdir(registry, { mode: 0o700 })
  const nativeSocket = join(root, 'herdr.sock'),
    socket = join(root, 'bridge.sock')
  const secret = randomBytes(32).toString('base64url')
  const headers: Record<string, unknown>[] = []
  const server = createServer((client) => {
    let data = ''
    client.on('error', () => {})
    client.on('data', (chunk) => {
      data += chunk
      const end = data.indexOf('\n')
      if (end < 0) return
      const { secret: given, ...header } = JSON.parse(data.slice(0, end))
      if (given !== secret) return void client.end('{"ok":false}\n')
      headers.push(header)
      const lines = answer(header)
      client.end(lines.map((line) => JSON.stringify(line) + '\n').join(''))
    })
  })
  await new Promise<void>((resolve) => server.listen(socket, resolve))
  await writeFile(
    join(registry, 'bridge.json'),
    JSON.stringify({
      version: 2,
      nativeSocket,
      socket,
      secret,
      node: process.execPath,
      payload: cliEntry,
    }),
    { mode: 0o600 },
  )
  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await rm(root, { recursive: true, force: true })
  })
  const canvas = (args: string[], env: NodeJS.ProcessEnv = {}) =>
    new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
      const child = spawn(process.execPath, cliArgs(['automation', ...args]), {
        cwd: root,
        env: {
          PATH: process.env.PATH,
          LANG: 'C.UTF-8',
          CANVAS_BRIDGE_REGISTRY_DIR: registry,
          HERDR_SOCKET_PATH: nativeSocket,
          HERDR_PANE_ID: 'w1:p1',
          ...env,
        },
      })
      let stdout = '',
        stderr = ''
      child.stdout.on('data', (data) => (stdout += data))
      child.stderr.on('data', (data) => (stderr += data))
      child.on('error', reject)
      child.on('close', (code) => resolve({ code, stdout, stderr }))
    })
  return { headers, canvas, nativeSocket }
}

test('canvas automation sends one request per command, as the options name it', async (t) => {
  const SESSION = '0f8fad5b-d9cb-469f-a165-70867728950e'
  const f = await fixture(t, (header) =>
    header.action === 'start'
      ? [{ ok: true, session: 'S-1', name: 'builder' }]
      : header.action === 'read'
        ? [
            { state: 'asking', expiresAt: 1 },
            { ok: true, text: 'screen', complete: true },
          ]
        : header.action === 'send'
          ? [{ ok: true, status: null, wait: { ended: true, reason: 'status', status: 'idle' } }]
          : [{ ok: true }],
  )
  const started = await f.canvas(['start', '--name', 'builder'])
  assert.deepEqual([started.code, started.stdout, started.stderr], [0, 'S-1\n', ''])
  const read = await f.canvas(['read', 'Alpha/build', '--lines', '20'])
  assert.deepEqual([read.code, read.stdout], [0, 'screen\n'], 'a person was asked, then it read')
  const sent = await f.canvas(['send', 'Alpha/build/2', 'make test', '--wait', '--timeout', '30'], {
    CANVAS_AUTOMATION_SESSION: SESSION,
  })
  assert.equal(sent.code, 0, sent.stderr)
  assert.deepEqual(JSON.parse(sent.stdout).wait, { ended: true, reason: 'status', status: 'idle' })
  assert.equal((await f.canvas(['keys', 'Alpha/build', 'ctrl+c', 'enter'])).code, 0)
  const frame = { version: 1, nativeSocket: f.nativeSocket, paneId: 'w1:p1', kind: 'automation' }
  assert.deepEqual(f.headers, [
    { ...frame, action: 'start', name: 'builder' },
    { ...frame, action: 'read', target: 'Alpha/build', lines: 20 },
    {
      ...frame,
      action: 'send',
      session: SESSION,
      target: 'Alpha/build/2',
      timeout: 30,
      text: 'make test',
      wait: true,
    },
    { ...frame, action: 'keys', target: 'Alpha/build', keys: ['ctrl+c', 'enter'] },
  ])
})

test('canvas automation says each refusal in its own words, never the server’s', async (t) => {
  const reasons: unknown[] = [
    { reason: 'automation-denied' },
    { reason: 'automation-taken', by: 'agent\u001b]52;c;x\u0007' },
    { reason: 'cli-automation' },
    { reason: 'automation-exclusive' },
    { reason: 'something new', error: 'private server text' },
  ]
  let next = 0
  const f = await fixture(t, () => [{ ok: false, ...(reasons[next++] as object) }])
  const said = []
  for (let index = 0; index < reasons.length; index++)
    said.push((await f.canvas(['take', 'Alpha/build'])).stderr)
  assert.deepEqual(said, [
    'canvas: denied in Canvas\n',
    'canvas: taken over by "agent\\u001b]52;c;x\\u0007"\n',
    'canvas: automation is off for this connection (Canvas: Edit connection › CLI › Automation)\n',
    'canvas: a person keeps this terminal in Canvas; it cannot be taken over\n',
    'canvas: Canvas rejected this request\n',
  ])
})

test('canvas automation usage errors name what is wrong and send nothing', async (t) => {
  const f = await fixture(t, () => [{ ok: true }])
  for (const [args, error] of [
    [['read'], 'automation read needs a TARGET'],
    [['start', 'extra'], 'automation start takes no arguments'],
    [['send', 'Alpha/build'], 'automation send takes TARGET and one TEXT'],
    [['keys', 'Alpha/build'], 'automation keys needs at least one KEY'],
    [['read', 'Alpha/build', '--wait'], '--wait does not apply to automation read'],
    [['wait', 'Alpha/build', '--timeout', 'soon'], '--timeout needs a number'],
    [['fly'], 'unknown automation command: fly'],
  ] as const) {
    const result = await f.canvas([...args])
    assert.equal(result.code, 2, args.join(' '))
    assert.ok(result.stderr.endsWith(`canvas automation: error: ${error}\n`), result.stderr)
  }
  assert.deepEqual(f.headers, [])
  const help = await f.canvas(['--help'])
  assert.equal(help.code, 0)
  assert.match(help.stdout, /^Usage: canvas automation <command>/u)
  assert.match(help.stdout, /On herdr: send types the text and\nEnter at once/u)
})

test('canvas automation escapes what other terminals named, in every line it prints', async (t) => {
  const evil = 'build\u001b]0;pwned\u0007‮'
  const f = await fixture(t, (header) =>
    header.action === 'ls'
      ? [{ ok: true, windows: [{ target: `Alpha/${evil}`, status: 'idle', taken: evil }] }]
      : [
          {
            ok: true,
            session: {
              id: 'x',
              name: evil,
              trust: 'none',
              origin: evil,
              grants: [],
              takeovers: [evil],
            },
          },
        ],
  )
  for (const args of [['ls'], ['status'], ['ls', '--json']]) {
    const { stdout } = await f.canvas(args)
    assert.doesNotMatch(stdout, /[\u0000-\u0009\u000b-\u001f\u007f-\u009f‮]/u, args.join(' '))
  }
})
