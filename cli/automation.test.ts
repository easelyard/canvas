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

const session = 'cvs_aaaaaaaaaaaa'
const env = { CANVAS_AUTOMATION_SESSION: session }
const terminal = 'cvt_111111111111'

test('canvas automation sends one request per command, as the options name it', async (t) => {
  const started = 'cvs_7k3q9m2xfdab'
  const replies: Record<string, unknown[]> = {
    start: [{ ok: true, session: started, name: 'builder' }],
    read: [
      { state: 'asking', expiresAt: 1 },
      { ok: true, text: 'screen', complete: true },
    ],
    send: [{ ok: true, sent: true, wait: { ended: true, reason: 'status', status: 'idle' } }],
    wait: [{ ok: true, ended: true, reason: 'quiet' }],
    keys: [{ ok: true }],
  }
  const f = await fixture(t, (header) => replies[header.action as string]!)
  // The id alone on standard output, for a script; how to keep it, for a person.
  const start = await f.canvas(['start', '--name', 'builder'])
  assert.deepEqual([start.code, start.stdout], [0, `${started}\n`])
  assert(start.stderr.includes(`--session ${started}`))
  // A flag beats the environment, and an id reads in any case.
  const read = await f.canvas(
    ['terminals', 'read', '--session', started.toUpperCase(), terminal, '--lines', '20'],
    env,
  )
  assert.deepEqual([read.code, read.stdout], [0, 'screen\n'], 'a person was asked, then it read')
  const send = await f.canvas(
    ['terminals', 'send', terminal, 'make test', '--wait', '--timeout', '30'],
    env,
  )
  assert.deepEqual(JSON.parse(send.stdout), {
    sent: true,
    wait: { ended: true, reason: 'status', status: 'idle' },
  })
  const quiet = ['terminals', 'wait', terminal, '--quiet', '2', '--timeout', '60']
  assert.deepEqual(JSON.parse((await f.canvas(quiet, env)).stdout), {
    ended: true,
    reason: 'quiet',
  })
  assert.equal((await f.canvas(['terminals', 'keys', terminal, 'ctrl+c', 'enter'], env)).code, 0)
  const frame = {
    version: 1,
    runtime: 'herdr',
    nativeSocket: f.machine.nativeSocket,
    paneId: 'w1:p1',
    kind: 'automation',
  }
  const targeted = { ...frame, session, target: terminal }
  assert.deepEqual(f.headers, [
    { ...frame, action: 'start', name: 'builder' },
    { ...targeted, action: 'read', session: started, lines: 20 },
    { ...targeted, action: 'send', timeout: 30, text: 'make test', wait: true },
    { ...targeted, action: 'wait', timeout: 60, quiet: 2 },
    { ...targeted, action: 'keys', keys: ['ctrl+c', 'enter'] },
  ])
})

test('a new terminal goes where its options say, whatever terminal asks', async (t) => {
  const f = await fixture(t, () => [{ ok: true }])
  const runtime = 'cvu_111111111111'
  for (const args of [
    ['--alongside', terminal],
    ['--runtime', runtime, '--new-space', 'Project'],
  ]) {
    const result = await f.canvas(
      ['terminals', 'create', '--origin-runtime', 'herdr', ...args],
      env,
    )
    assert.equal(result.code, 0, result.stderr)
  }
  assert.deepEqual(
    f.headers.map((header) => [header.runtime, header.target, header.args]),
    [
      ['herdr', terminal, {}],
      ['herdr', runtime, { newSpace: 'Project' }],
    ],
  )
})

test('canvas automation reads its session from the nearest .env up, after the environment', async (t) => {
  const f = await fixture(t, () => [
    { ok: true, session: { id: session, name: 'builder', grants: [], takeovers: [] } },
  ])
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
  assert.match(none.stderr, /use --session ID/u)
})

test('canvas automation says each refusal in its own words, never the server’s', async (t) => {
  let refusal: object
  const f = await fixture(t, () => [{ ok: false, ...refusal }])
  for (const [reply, said] of [
    [{ reason: 'automation-denied' }, /a person denied this/u],
    [
      { reason: 'automation-taken', by: 'agent\u001b]52;c;x\u0007' },
      /"agent\\u001b\]52;c;x\\u0007"/u,
    ],
    [{ reason: 'cli-automation' }, /Automation is off for this connection/u],
    [
      { reason: 'something new', error: 'server text' },
      /^canvas: Canvas rejected this request\n$/u,
    ],
  ] as const) {
    refusal = reply
    const { code, stderr } = await f.canvas(['terminals', 'take', terminal], env)
    assert.equal(code, 1)
    assert.match(stderr, said)
  }
})

test('canvas automation usage errors name what is wrong and send nothing', async (t) => {
  const f = await fixture(t, () => [{ ok: true }])
  for (const [args, message] of [
    [['terminals', 'create', '--runtime', 'cvu_111111111111'], /--new-space/],
    [['terminals', 'create', '--alongside', terminal, '--new-space', 'X'], /--alongside/],
    [['status', '--session', 'cvs_short'], /session ID/],
    [['terminals', 'send', terminal], /text/],
    [['terminals', 'read', terminal, '--wait'], /--wait/],
    [['terminals', 'wait', terminal, '--quiet', '0'], /positive/],
    [['terminals', 'wait', terminal, '--quiet', '2', '--output', 'x'], /--quiet.*--output/],
  ] as const) {
    const result = await f.canvas([...args], env)
    assert.equal(result.code, 2, args.join(' '))
    assert.match(result.stderr, message)
    assert.equal(result.stdout, '')
  }
  assert.deepEqual(f.headers, [])
})

test('workspace commands accept Markdown tasks and negative coordinates unchanged', async (t) => {
  const f = await fixture(t, () => [{ ok: true }])
  const text = '- [ ] Publish'
  const canvas = 'cvc_111111111111'
  const note = 'cvn_111111111111'
  const created = await f.canvas(['notes', 'create', '--manage', '--text', text], env)
  assert.equal(created.code, 0, created.stderr)
  assert.deepEqual(f.headers[0]?.args, { manage: true, text })
  const added = await f.canvas(['canvases', 'add', canvas, note, '--x', '-120', '--y', '0'], env)
  assert.equal(added.code, 0, added.stderr)
  assert.deepEqual(f.headers[1]?.args, { card: note, x: -120, y: 0 })
})

test('canvas automation escapes what other terminals named, in every line it prints', async (t) => {
  const evil = '构建 🚀\u001b]0;pwned\u0007\u202e\u{e0041}'
  const named = { id: terminal, name: evil, path: `Alpha/herdr/${evil}` }
  const f = await fixture(t, (header) => [
    header.action === 'ls'
      ? { ok: true, terminals: [{ ...named, status: 'idle', taken: evil }] }
      : {
          ok: true,
          session: {
            id: session,
            name: evil,
            preset: 'assist',
            origin: named,
            grants: [],
            takeovers: [named],
            rules: [],
            edits: [],
          },
        },
  ])
  for (const args of [['terminals', 'ls'], ['status'], ['terminals', 'ls', '--json']]) {
    const { code, stdout } = await f.machine.run(['automation', ...args], { env, tty: true })
    assert.equal(code, 0)
    assert.match(stdout, /构建 🚀\\u001b\]0;pwned\\u0007\\u202e\\udb40\\udc41/u)
    assert.doesNotMatch(stdout, /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\p{Cf}]/u, args.join(' '))
  }
})
