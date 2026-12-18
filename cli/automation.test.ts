import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Duplex } from 'node:stream'
import { machineEndpoint } from './test-cli.ts'

/**
 * A Canvas machine endpoint that answers each `canvas automation` request with the lines a test
 * gives it, and the CLI run in a herdr pane of that machine.
 */
async function fixture(t: TestContext, answer: (header: Record<string, unknown>) => unknown[]) {
  const machine = await machineEndpoint(t)
  const headers: Record<string, unknown>[] = []
  machine.onCommand((stream: Duplex) => {
    let data = ''
    stream.on('data', (chunk: Buffer) => {
      data += chunk.toString()
      const end = data.indexOf('\n')
      if (end < 0) return
      const header = JSON.parse(data.slice(0, end)) as Record<string, unknown>
      headers.push(header)
      const lines = answer(header)
      stream.end(lines.map((line) => JSON.stringify(line) + '\n').join(''))
    })
  })
  const canvas = (args: string[], env: NodeJS.ProcessEnv = {}, cwd?: string) =>
    machine.run(['automation', ...args], { env, ...(cwd ? { cwd } : {}) })
  return { headers, canvas, machine }
}

const session = {
  id: 'cvs_aaaaaaaaaaaa',
  name: 'builder',
  preset: 'assist',
  grants: [],
  takeovers: [],
}

test('canvas automation sends one request per command, as the options name it', async (t) => {
  const STARTED = 'cvs_7k3q9m2xfdab',
    SESSION = 'cvs_0f8fad5bd9ab'
  const f = await fixture(t, (header) =>
    header.action === 'start'
      ? [{ ok: true, session: STARTED, name: 'builder' }]
      : header.action === 'read'
        ? [
            { state: 'asking', expiresAt: 1 },
            { ok: true, text: 'screen', complete: true },
          ]
        : header.action === 'send'
          ? [{ ok: true, sent: true, wait: { ended: true, reason: 'status', status: 'idle' } }]
          : header.action === 'wait'
            ? [{ ok: true, ended: true, reason: 'quiet' }]
            : [{ ok: true }],
  )
  // The id alone on standard output, for a script; how to keep it, for a person.
  const started = await f.canvas(['start', '--name', 'builder'])
  assert.deepEqual(
    [started.code, started.stdout, started.stderr],
    [
      0,
      `${STARTED}\n`,
      `canvas: later commands need this session: --session ${STARTED}, or CANVAS_AUTOMATION_SESSION=${STARTED} in the environment or in a .env here or above\n`,
    ],
  )
  // A flag beats the environment, and an id reads in any case, I and L as 1, O as 0.
  const read = await f.canvas(
    ['read', '--session', 'CVS_7K3Q9M2XFDAB', 'Alpha/build', '--lines', '20'],
    { CANVAS_AUTOMATION_SESSION: SESSION },
  )
  assert.deepEqual([read.code, read.stdout], [0, 'screen\n'], 'a person was asked, then it read')
  const sent = await f.canvas(['send', 'Alpha/build/2', 'make test', '--wait', '--timeout', '30'], {
    CANVAS_AUTOMATION_SESSION: SESSION,
  })
  assert.equal(sent.code, 0, sent.stderr)
  assert.deepEqual(JSON.parse(sent.stdout).wait, { ended: true, reason: 'status', status: 'idle' })
  assert.equal(JSON.parse(sent.stdout).sent, true, 'a send says the input was submitted')
  const quiet = await f.canvas(['wait', 'Alpha/build', '--quiet', '2', '--timeout', '60'], {
    CANVAS_AUTOMATION_SESSION: SESSION,
  })
  assert.deepEqual(
    [quiet.code, JSON.parse(quiet.stdout)],
    [0, { ended: true, reason: 'quiet' }],
    'a quiet wait says what it ended on',
  )
  assert.equal(
    (
      await f.canvas(['keys', 'Alpha/build', 'ctrl+c', 'enter'], {
        CANVAS_AUTOMATION_SESSION: 'cvs_0f8fad5bd9al',
      })
    ).code,
    0,
  )
  const frame = {
    version: 1,
    runtime: 'herdr',
    nativeSocket: f.machine.nativeSocket,
    paneId: 'w1:p1',
    kind: 'automation',
  }
  assert.deepEqual(f.headers, [
    { ...frame, action: 'start', name: 'builder' },
    { ...frame, action: 'read', session: STARTED, target: 'Alpha/build', lines: 20 },
    {
      ...frame,
      action: 'send',
      session: SESSION,
      target: 'Alpha/build/2',
      timeout: 30,
      text: 'make test',
      wait: true,
    },
    { ...frame, action: 'wait', session: SESSION, target: 'Alpha/build', timeout: 60, quiet: 2 },
    {
      ...frame,
      action: 'keys',
      session: 'cvs_0f8fad5bd9a1',
      target: 'Alpha/build',
      keys: ['ctrl+c', 'enter'],
    },
  ])
})

test('canvas automation reads its session from the nearest .env up, after the environment', async (t) => {
  const f = await fixture(t, () => [{ ok: true, session }])
  const top = await mkdtemp(join(tmpdir(), 'canvas-dotenv-'))
  t.after(() => rm(top, { recursive: true, force: true }))
  const deeper = join(top, 'project', 'src')
  await mkdir(deeper, { recursive: true })
  await writeFile(join(top, '.env'), 'CANVAS_AUTOMATION_SESSION=cvs_aaaaaaaaaaaa\n')
  await writeFile(
    join(top, 'project', '.env'),
    "OTHER=1\nexport CANVAS_AUTOMATION_SESSION='cvs_bbbbbbbbbbbb' # this project's\n",
  )
  assert.equal((await f.canvas(['status'], {}, deeper)).code, 0)
  assert.equal(
    (await f.canvas(['status'], { CANVAS_AUTOMATION_SESSION: 'cvs_cccccccccccc' }, deeper)).code,
    0,
  )
  assert.equal((await f.canvas(['status'], {}, top)).code, 0)
  assert.deepEqual(
    f.headers.map((header) => header.session),
    ['cvs_bbbbbbbbbbbb', 'cvs_cccccccccccc', 'cvs_aaaaaaaaaaaa'],
    'the nearest .env, the environment before any file',
  )
  const empty = await mkdtemp(join(tmpdir(), 'canvas-dotenv-none-'))
  t.after(() => rm(empty, { recursive: true, force: true }))
  const none = await f.canvas(['status'], {}, empty)
  assert.equal(none.code, 2)
  assert.match(none.stderr, /automation status needs a session: --session ID/u)
})

test('canvas automation says each refusal in its own words, never the server’s', async (t) => {
  const reasons: unknown[] = [
    { reason: 'automation-denied' },
    { reason: 'automation-timeout' },
    { reason: 'automation-taken', by: 'agent\u001b]52;c;x\u0007' },
    { reason: 'cli-automation' },
    { reason: 'automation-exclusive' },
    { reason: 'something new', error: 'private server text' },
  ]
  let next = 0
  const f = await fixture(t, () => [{ ok: false, ...(reasons[next++] as object) }])
  const said = []
  for (let index = 0; index < reasons.length; index++)
    said.push(
      (await f.canvas(['take', 'Alpha/build'], { CANVAS_AUTOMATION_SESSION: 'cvs_aaaaaaaaaaaa' }))
        .stderr,
    )
  assert.deepEqual(said, [
    'canvas: a person denied this in Canvas\n',
    'canvas: nobody answered in Canvas in time\n',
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
    [['start', '--session', 'cvs_aaaaaaaaaaaa'], '--session does not apply to automation start'],
    [
      ['status', '--session', 'cvs_short'],
      '--session is not a session id canvas automation start printed',
    ],
    [['send', 'Alpha/build'], 'automation send takes TARGET and one TEXT'],
    [['keys', 'Alpha/build'], 'automation keys needs at least one KEY'],
    [['read', 'Alpha/build', '--wait'], '--wait does not apply to automation read'],
    [['wait', 'Alpha/build', '--timeout', 'soon'], '--timeout needs a number'],
    [['wait', 'Alpha/build', '--quiet', 'soon'], '--quiet needs a number'],
    [['wait', 'Alpha/build', '--quiet', '0'], '--quiet needs a positive number'],
    [
      ['wait', 'Alpha/build', '--quiet', '2', '--output', 'x'],
      'automation wait takes --output or --quiet, not both',
    ],
    [['fly'], 'unknown automation command: fly'],
  ] as const) {
    const result = await f.canvas([...args], { CANVAS_AUTOMATION_SESSION: 'cvs_aaaaaaaaaaaa' })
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
              preset: 'assist',
              origin: evil,
              grants: [],
              takeovers: [evil],
            },
          },
        ],
  )
  for (const args of [['ls'], ['status'], ['ls', '--json']]) {
    const { stdout } = await f.canvas(args, { CANVAS_AUTOMATION_SESSION: 'cvs_aaaaaaaaaaaa' })
    assert.doesNotMatch(stdout, /[\u0000-\u0009\u000b-\u001f\u007f-\u009f‮]/u, args.join(' '))
  }
})
