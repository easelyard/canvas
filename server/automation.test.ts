import { setImmediate as tick, setTimeout as sleep } from 'node:timers/promises'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { idPattern } from '../shared/ids.ts'
import { createApp } from './app.ts'
import type { TerminalManager } from './terminals.ts'
import { connectFixture } from './test-connect.ts'
import type { Connection } from './state.ts'
import { testConnectionId } from './test-ids.ts'

/** Waits for a prompt to show in the shared state, as a browser would see it. */
async function prompted(f: Awaited<ReturnType<typeof connectFixture>>, count = 1) {
  for (let i = 0; i < 400; i++) {
    const prompts = f.store.snapshot().automation.prompts
    if (prompts.length >= count) return prompts
    await sleep(10)
  }
  assert.fail('no prompt reached the browsers')
}
const target = (
  f: Awaited<ReturnType<typeof connectFixture>>,
  windowId: string,
  names?: { connection: string; window: string },
) => ({
  terminalId: f.terminalId(windowId),
  connection: names?.connection ?? f.connection.name,
  window: names?.window ?? windowId,
})

test('automation: reads ask a person, each answer applies as named, and silence denies', async (t) => {
  const f = await connectFixture(t)
  f.store.updateSettings({ automation: { promptSeconds: 5 } })
  const started = await f.canvas(['automation', 'start', '--name', 'builder'])
  assert.equal(started.code, 0, started.stderr)
  const session = started.stdout.trim()
  assert.match(session, idPattern('session'))
  assert.match(started.stderr, new RegExp(`CANVAS_AUTOMATION_SESSION=${session} `))
  // Every browser knows the sessions that run, and whether each is at work; its terminal does not
  // show it.
  assert.deepEqual(f.store.snapshot().automation.sessions, [
    { id: session, name: 'builder', state: 'active' },
  ])
  assert.deepEqual(f.automation.windowState(f.terminalId('origin')), {
    type: 'automation',
    takeover: null,
    exclusive: false,
  })
  const ls = await f.canvas(['automation', 'terminals', 'ls'])
  assert.deepEqual(
    JSON.parse(ls.stdout).terminals.map((item: { path: string; access: string }) => [
      item.path,
      item.access,
    ]),
    [
      ['Alpha/herdr/agent', 'none'],
      ['Alpha/herdr/build', 'none'],
      ['Alpha/herdr/docs', 'none'],
    ],
    'with no preset, ls names every terminal and the access it lacks',
  )

  // Denied.
  let reading = f.canvas(['automation', 'terminals', 'read', f.terminalId('build')])
  let [prompt] = await prompted(f)
  assert.deepEqual(
    [prompt!.name, prompt!.terminalId, prompt!.access],
    ['builder', f.terminalId('build'), 'read'],
  )
  assert.ok(f.automation.answer(prompt!.id, 'deny'))
  let read = await reading
  assert.equal(read.code, 1)
  assert.equal(read.stderr, 'canvas: a person denied this in Canvas\n')
  assert.deepEqual(f.calls, [], 'a denied read never reaches the terminal')

  // Once: this read only.
  reading = f.canvas(['automation', 'terminals', 'read', f.terminalId('build'), '--lines', '5'])
  ;[prompt] = await prompted(f)
  f.automation.answer(prompt!.id, 'once')
  read = await reading
  assert.equal(read.code, 0, read.stderr)
  assert.equal(read.stdout, 'screen of build-pane\n')
  assert.deepEqual(f.calls.at(-1), { op: 'read', terminal: 'build-pane', lines: 5 })

  // This terminal for the session: asks no more for it, but still asks for another.
  reading = f.canvas(['automation', 'terminals', 'read', f.terminalId('build')])
  ;[prompt] = await prompted(f)
  f.automation.answer(prompt!.id, 'session')
  assert.equal((await reading).code, 0)
  assert.equal((await f.canvas(['automation', 'terminals', 'read', f.terminalId('build')])).code, 0)
  const listed = JSON.parse((await f.canvas(['automation', 'terminals', 'ls'])).stdout)
  assert.deepEqual(
    listed.terminals.map((item: { path: string }) => item.path),
    ['Alpha/herdr/agent', 'Alpha/herdr/build', 'Alpha/herdr/docs'],
    'ls still names every terminal, whatever the session may read',
  )
  reading = f.canvas(['automation', 'terminals', 'read', f.terminalId('docs')])
  ;[prompt] = await prompted(f)
  assert.equal(prompt!.terminalId, f.terminalId('docs'))

  // No answer in time: denied, saying it was the deadline, not a person.
  read = await reading
  assert.equal(read.code, 1)
  assert.equal(read.stderr, 'canvas: nobody answered in Canvas in time\n')
  assert.deepEqual(f.store.snapshot().automation.prompts, [])
  const expired = f.store.automation
    .timeline(session)
    .find((row) => row.kind === 'event' && row.event === 'answer' && row.answer === 'expired')
  assert.ok(expired, 'its timeline says it expired')
})

test('automation: preset from a prompt covers every terminal; only a takeover lets a session type', async (t) => {
  const f = await connectFixture(t)
  const session = (await f.canvas(['automation', 'start'])).stdout.trim()
  const typed = await f.canvas(['automation', 'terminals', 'send', f.terminalId('build'), 'make'])
  assert.equal(typed.code, 1)
  assert.equal(
    typed.stderr,
    'canvas: take this terminal over first (canvas automation terminals take)\n',
  )

  const taking = f.canvas(['automation', 'terminals', 'take', f.terminalId('build')])
  const [prompt] = await prompted(f)
  assert.equal(prompt!.access, 'take')
  assert.equal(
    f.automation.answer(prompt!.id, 'preset-view'),
    false,
    'read preset cannot answer a take',
  )
  f.automation.answer(prompt!.id, 'preset-unsafe')
  assert.equal((await taking).code, 0)
  assert.equal(f.store.automation.session(session)?.preset, 'unsafe')
  assert.ok(f.automation.locked(f.terminalId('build')), 'browsers may only read it now')
  assert.deepEqual(
    f.published.at(-1),
    {
      terminalId: f.terminalId('build'),
      message: {
        type: 'automation',
        takeover: { sessionId: session, name: f.store.automation.session(session)!.name },
        exclusive: false,
      },
    },
    'every viewer of the window is told who holds it',
  )
  assert.deepEqual(
    f.automation
      .sessions({ size: 15 })
      .items.find((item) => item.id === session)
      ?.takeovers.map((item) => item.terminalId),
    [f.terminalId('build')],
  )

  const sent = await f.canvas([
    'automation',
    'terminals',
    'send',
    f.terminalId('build'),
    'make test',
    '--json',
  ])
  assert.equal(sent.code, 0, sent.stderr)
  assert.deepEqual(JSON.parse(sent.stdout), { sent: true }, 'the answer is the input, not a status')
  assert.deepEqual(f.calls.at(-1), {
    op: 'send',
    terminal: 'build-pane',
    text: 'make test',
    caller: `canvas:${session}`,
  })
  assert.equal(
    (await f.canvas(['automation', 'terminals', 'keys', f.terminalId('build'), 'ctrl+c'])).code,
    0,
  )
  assert.equal(
    (await f.canvas(['automation', 'terminals', 'interrupt', f.terminalId('build')])).stdout,
    '{"key":"ctrl+c","outcome":"stopped"}\n',
  )
  // Preset read-write reads anything without asking.
  assert.equal((await f.canvas(['automation', 'terminals', 'read', f.terminalId('docs')])).code, 0)
  const waited = await f.canvas(['automation', 'terminals', 'wait', f.terminalId('build')])
  assert.deepEqual(JSON.parse(waited.stdout), { ended: true, reason: 'status', status: 'idle' })

  const activity = f.store.automation.timeline(session).find((row) => row.kind === 'activity')
  assert.deepEqual(
    activity?.kind === 'activity' &&
      activity.terminals.map(({ window, reads, writes }) => [window, reads, writes]),
    [
      ['build', 1, 3],
      ['docs', 1, 0],
    ],
  )

  const { session: state } = JSON.parse((await f.canvas(['automation', 'status'])).stdout)
  const [held] = state.takeovers
  assert.equal(held.id, f.terminalId('build'))
  assert.equal((await f.canvas(['automation', 'terminals', 'release', held.id])).code, 0)
  assert.equal(f.automation.locked(f.terminalId('build')), false)
})

test('automation: a temporarily unavailable terminal can still be identified and released', async (t) => {
  const f = await connectFixture(t)
  const run = (...args: string[]) => f.canvas(['automation', ...args], null)
  const id = f.terminalId('build')
  const session = (await run('start')).stdout.trim()
  await f.automation.setGrant(session, target(f, 'build'), 'take')
  assert.equal((await run('terminals', 'take', id)).code, 0)
  f.slow.listing = () => {
    throw new Error('offline')
  }
  const status = await run('status')
  assert.equal(status.code, 0, status.stderr)
  const { grants, takeovers } = JSON.parse(status.stdout).session
  assert.equal(grants[0].id, id)
  assert.deepEqual(takeovers, [{ id, name: 'build', path: 'Alpha/herdr/build', offline: true }])
  assert.equal((await run('terminals', 'release', takeovers[0].id)).code, 0)
  assert.equal(f.automation.locked(f.terminalId('build')), false)
})

test('automation: a quiet wait ends once the screen settles, and times out while it keeps changing', async (t) => {
  const f = await connectFixture(t)
  await f.canvas(['automation', 'start'])
  const target = f.terminalId('build')
  // A wait reads by the session's rights like a read: a person's answer covers it, and the screen
  // it then follows is the terminal's own.
  const waiting = f.canvas(['automation', 'terminals', 'wait', target, '--quiet', '0.05'])
  const [prompt] = await prompted(f)
  f.automation.answer(prompt!.id, 'session')
  const quiet = await waiting
  assert.equal(quiet.code, 0, quiet.stderr)
  assert.deepEqual(JSON.parse(quiet.stdout), { ended: true, reason: 'quiet' })
  // A screen that keeps changing never settles before the deadline.
  let ticks = 0
  f.slow.screen = () => `tick ${++ticks}`
  const changing = await f.canvas([
    'automation',
    'terminals',
    'wait',
    target,
    '--quiet',
    '0.05',
    '--timeout',
    '0.3',
  ])
  assert.equal(changing.code, 0, changing.stderr)
  assert.deepEqual(JSON.parse(changing.stdout), { ended: false, reason: 'timeout' })
  assert.ok(ticks > 1, 'it read the screen more than once')
})

test('automation: a takeover is exclusive across sessions, and a kept window refuses it outright', async (t) => {
  const f = await connectFixture(t)
  const first = (await f.canvas(['automation', 'start', '--name', 'first'])).stdout.trim()
  // Another terminal of the connection starts its own session.
  const second = (
    await f.canvas(['automation', 'start', '--name', 'second'], 'docs-pane')
  ).stdout.trim()
  for (const id of [first, second]) f.automation.setPreset(id, 'unsafe')
  assert.equal((await f.canvas(['automation', 'terminals', 'take', f.terminalId('build')])).code, 0)
  const refused = await f.canvas(
    ['automation', 'terminals', 'take', f.terminalId('build')],
    'docs-pane',
  )
  assert.equal(refused.code, 1)
  assert.equal(refused.stderr, 'canvas: taken over by "first"\n')
  const typed = await f.canvas(
    ['automation', 'terminals', 'send', '--session', second, f.terminalId('build'), 'x'],
    null,
  )
  assert.equal(typed.stderr, 'canvas: taken over by "first"\n')
  // Reading is unaffected.
  assert.equal(
    (await f.canvas(['automation', 'terminals', 'read', f.terminalId('build')], 'docs-pane')).code,
    0,
  )

  // 收回: a person keeps it. The takeover ends; nobody may take it again until they stop.
  f.automation.setExclusive(target(f, 'build'), true)
  assert.equal(f.automation.locked(f.terminalId('build')), false)
  assert.deepEqual(f.automation.windowState(f.terminalId('build')), {
    type: 'automation',
    takeover: null,
    exclusive: true,
  })
  for (const pane of ['origin-pane', 'docs-pane']) {
    const again = await f.canvas(['automation', 'terminals', 'take', f.terminalId('build')], pane)
    assert.equal(again.code, 1)
    assert.equal(
      again.stderr,
      'canvas: a person keeps this terminal in Canvas; it cannot be taken over\n',
    )
  }
  assert.deepEqual(f.store.snapshot().automation.prompts, [], 'a kept window is never asked about')
  f.automation.setExclusive(target(f, 'build'), false)
  assert.equal(
    (await f.canvas(['automation', 'terminals', 'take', f.terminalId('build')], 'docs-pane')).code,
    0,
  )
})

test('automation: a session ends with end, revoke, or its terminal; idle takeovers are released', async (t) => {
  const f = await connectFixture(t)
  const run = (args: string[], pane?: string | null) => f.canvas(['automation', ...args], pane)
  let session = (await run(['start'])).stdout.trim()
  assert.equal((await run(['end'])).code, 0)
  assert.equal(f.store.automation.session(session), undefined)
  assert.equal(
    (await run(['status'])).stderr,
    'canvas: this automation session has ended: it was ended\n',
  )
  // A command that names no session is refused before it reaches Canvas: none is guessed.
  const unnamed = await f.canvas(['automation', 'status'], 'origin-pane', {
    CANVAS_AUTOMATION_SESSION: '',
  })
  assert.equal(unnamed.code, 2)
  assert.match(unnamed.stderr, /--session ID/u)

  session = (await run(['start'])).stdout.trim()
  f.automation.setPreset(session, 'unsafe')
  assert.equal((await run(['terminals', 'take', f.terminalId('docs')])).code, 0)
  assert.ok(f.automation.revoke(session))
  assert.equal(f.automation.locked(f.terminalId('docs')), false, 'its takeover ends with it')

  // The terminal that started it closes: listed no more, its session ends.
  session = (await run(['start'])).stdout.trim()
  f.windows.splice(0, 1)
  const status = await run(['status', '--session', session], null)
  assert.equal(status.stderr, 'canvas: this automation session has ended: its terminal closed\n')
  assert.equal(f.store.automation.session(session), undefined)

  // A takeover idle past the setting is released by the sweep.
  session = (await run(['start'], 'docs-pane')).stdout.trim()
  f.automation.setPreset(session, 'unsafe')
  assert.equal((await run(['terminals', 'take', f.terminalId('build')], 'docs-pane')).code, 0)
  f.store.updateSettings({ automation: { takeoverIdleMinutes: 1 } })
  f.store.db.prepare('UPDATE automation_takeovers SET active_at=?').run(Date.now() - 61_000)
  f.automation.sweep()
  assert.equal(f.automation.locked(f.terminalId('build')), false)
  // So is a session idle past its own.
  f.store.db.prepare('UPDATE automation_sessions SET active_at=?').run(Date.now() - 25 * 3_600_000)
  f.automation.sweep()
  assert.equal(f.store.automation.session(session), undefined)
})

test('automation: a request outside any pane names its session; another connection’s is refused', async (t) => {
  const f = await connectFixture(t)
  const session = (await f.canvas(['automation', 'start'], null)).stdout.trim()
  assert.equal(f.store.automation.session(session)?.terminalId, undefined)
  f.automation.setPreset(session, 'view')
  const read = await f.canvas(['automation', 'terminals', 'read', f.terminalId('docs')], null, {
    CANVAS_AUTOMATION_SESSION: session,
  })
  assert.equal(read.code, 0, read.stderr)
  assert.deepEqual(f.calls.at(-1), { op: 'read', terminal: 'docs-pane', lines: undefined })
  // A session of another connection is not this connection's to use, whatever its preset.
  const other = f.store.put<Connection>('connection', {
    id: testConnectionId(),
    name: 'Beta',
    transport: 'local',
  })
  const otherRuntime = f.store.createRuntime({
    connectionId: other.id,
    name: 'Core',
    runtime: 'hc',
  })
  const elsewhere = f.store.automation.start('elsewhere', other.id, otherRuntime.id, undefined, '')
  f.automation.setPreset(elsewhere.id, 'unsafe')
  for (const id of [elsewhere.id, 'cvs_000000000000']) {
    const forged = await f.canvas([
      'automation',
      'terminals',
      'read',
      '--session',
      id,
      f.terminalId('docs'),
    ])
    assert.equal(forged.code, 1)
    assert.match(forged.stderr, /^canvas: no such automation session on this connection/u)
  }
  const malformed = await f.canvas([
    'automation',
    'terminals',
    'read',
    '--session',
    randomUUID(),
    f.terminalId('docs'),
  ])
  assert.equal(malformed.code, 2)
  assert.match(malformed.stderr, /--session is not a session ID/u)
  const missing = await f.canvas(['automation', 'terminals', 'read', 'cvt_000000000000'], null, {
    CANVAS_AUTOMATION_SESSION: session,
  })
  assert.equal(
    missing.stderr,
    'canvas: terminal not found. Run canvas automation terminals ls for current IDs and access levels\n',
  )
})

test('automation: a prompt says where its session started, which its own name cannot change', async (t) => {
  const f = await connectFixture(t)
  await f.canvas(['automation', 'start', '--name', 'agent‮ (Alpha/docs)\nfake'], 'docs-pane')
  const reading = f.canvas(['automation', 'terminals', 'read', f.terminalId('build')], 'docs-pane')
  const [prompt] = await prompted(f)
  assert.equal(prompt!.name, 'agent  (Alpha/docs) fake')
  assert.deepEqual(prompt!.origin, {
    runtimeId: f.runtime.id,
    connectionId: f.connection.id,
    terminalId: f.terminalId('docs'),
  })
  f.automation.answer(prompt!.id, 'deny')
  await reading
})

test('automation: turning it off for a connection ends its sessions and their takeovers', async (t) => {
  const f = await connectFixture(t)
  const session = (await f.canvas(['automation', 'start'])).stdout.trim()
  f.automation.setPreset(session, 'unsafe')
  assert.equal((await f.canvas(['automation', 'terminals', 'take', f.terminalId('build')])).code, 0)
  f.setCli({ automation: false })
  assert.equal(f.store.automation.session(session), undefined)
  assert.equal(f.automation.locked(f.terminalId('build')), false, 'nothing stays locked')
})

test('automation: a person taking the window back stops a send the runtime has not typed yet', async (t) => {
  const f = await connectFixture(t)
  const session = (await f.canvas(['automation', 'start'])).stdout.trim()
  f.automation.setPreset(session, 'unsafe')
  assert.equal((await f.canvas(['automation', 'terminals', 'take', f.terminalId('build')])).code, 0)
  let resume!: () => void
  f.slow.send = new Promise((resolve) => (resume = resolve))
  const reached = new Promise<void>((resolve) => (f.slow.reached = resolve))
  const sending = f.canvas([
    'automation',
    'terminals',
    'send',
    f.terminalId('build'),
    'rm -rf build',
  ])
  // Its request reached the runtime, which has not typed it.
  await reached
  f.automation.setExclusive(target(f, 'build'), true)
  resume()
  const sent = await sending
  assert.equal(sent.code, 1)
  assert.equal(
    sent.stderr,
    'canvas: a person took this terminal back in Canvas; nothing was typed\n',
  )
  assert.deepEqual(
    f.calls.filter((call) => call.op === 'send'),
    [],
    'nothing was typed after 收回',
  )
  // Its window closing says that, not that a person took it.
  assert.equal((await f.canvas(['automation', 'terminals', 'take', f.terminalId('docs')])).code, 0)
  f.slow.send = new Promise((resolve) => (resume = resolve))
  const closedReached = new Promise<void>((resolve) => (f.slow.reached = resolve))
  const closing = f.canvas(['automation', 'terminals', 'send', f.terminalId('docs'), 'make'])
  await closedReached
  f.store.removeTerminal(f.terminalId('docs'))
  resume()
  assert.equal((await closing).stderr, 'canvas: this terminal closed; nothing was typed\n')
})

test('automation: waiting requests never take the slots of the connection’s other commands', async (t) => {
  const f = await connectFixture(t)
  const reads = await Promise.all(
    Array.from({ length: 6 }, async (_, index) => {
      const pane = ['origin-pane', 'build-pane', 'docs-pane'][index % 3]!
      if (index < 3) await f.canvas(['automation', 'start'], pane)
      return pane
    }),
  )
  const waiting = reads.map((pane) =>
    f.canvas(['automation', 'terminals', 'read', f.terminalId('docs')], pane),
  )
  await prompted(f, 3)
  const listed = await f.canvas(['assets', 'ls'])
  assert.equal(listed.code, 0, listed.stderr)
  for (const prompt of f.store.snapshot().automation.prompts) f.automation.answer(prompt.id, 'deny')
  await Promise.all(waiting)
})

test('automation: a request in flight stops when its session ends, and says why', async (t) => {
  const f = await connectFixture(t)
  const session = (await f.canvas(['automation', 'start'])).stdout.trim()
  f.automation.setPreset(session, 'view')
  f.slow.read = new Promise(() => {})
  const reached = new Promise<void>((resolve) => (f.slow.reached = resolve))
  const reading = f.canvas(['automation', 'terminals', 'read', f.terminalId('build')])
  // A person ends it while the read waits on the runtime.
  await reached
  f.automation.revoke(session)
  const read = await reading
  assert.equal(read.code, 1)
  assert.equal(
    read.stderr,
    'canvas: this automation session has ended: a person ended it in Canvas\n',
  )
})

test('automation: sessions in one pane or outside any run side by side, each named by its id', async (t) => {
  const f = await connectFixture(t)
  const one = (await f.canvas(['automation', 'start'], null)).stdout.trim()
  const two = (await f.canvas(['automation', 'start'], null)).stdout.trim()
  const pane = (await f.canvas(['automation', 'start'])).stdout.trim()
  const again = (await f.canvas(['automation', 'start'])).stdout.trim()
  assert.equal(new Set([one, two, pane, again]).size, 4)
  for (const id of [one, two, pane, again]) {
    assert.ok(f.store.automation.session(id), 'starting ends no other session')
    const status = await f.canvas(['automation', 'status', '--session', id.toUpperCase()])
    assert.equal(status.code, 0, 'an id is read in any case')
    assert.equal(JSON.parse(status.stdout).session.id, id)
  }
})

test('automation: a connection runs a few sessions at once; one more is refused and told which', async (t) => {
  const f = await connectFixture(t)
  f.store.updateSettings({ automation: { sessionLimit: 2 } })
  const one = (await f.canvas(['automation', 'start', '--name', 'one'])).stdout.trim()
  const two = (await f.canvas(['automation', 'start', '--name', 'two'], null)).stdout.trim()
  // Its pane learns the ids it started alone: another terminal's are that terminal's to use.
  const refused = await f.canvas(['automation', 'start', '--name', 'three'])
  assert.equal(refused.code, 1)
  assert.equal(
    refused.stderr,
    [
      'canvas: this connection already runs 2 automation sessions, its limit in Canvas; end one first, with canvas automation end --session ID for those started here, or in Canvas:',
      `  ${one} "one" started in "Alpha/herdr/agent" ${f.terminalId('origin')}`,
      '  (another terminal’s) "two"',
      '',
    ].join('\n'),
  )
  assert.doesNotMatch(
    (await f.canvas(['automation', 'start'], 'docs-pane')).stderr,
    new RegExp(`${one}|${two}`),
  )
  assert.deepEqual(
    f.store.automation.sessionsOf(f.connection.id).map((item) => item.id),
    [one, two],
    'nothing ends to make room',
  )
  assert.equal((await f.canvas(['automation', 'end', '--session', one])).code, 0)
  assert.equal((await f.canvas(['automation', 'start'], 'docs-pane')).code, 0)
})

test('automation: a session named in a .env here or above is the one later commands use', async (t) => {
  const f = await connectFixture(t)
  const session = (await f.canvas(['automation', 'start', '--name', 'kept'])).stdout.trim()
  await writeFile(
    join(f.work, '.env'),
    `# an agent's\nexport CANVAS_AUTOMATION_SESSION="${session}"\n`,
  )
  await mkdir(join(f.work, 'deeper', 'still'), { recursive: true })
  const status = await f.canvas(['automation', 'status', '--json'], 'origin-pane', {
    CANVAS_AUTOMATION_SESSION: '',
  })
  assert.equal(status.code, 0, status.stderr)
  assert.equal(JSON.parse(status.stdout).session.name, 'kept')
})

test('automation: every way a takeover ends tells the browsers, an ended session’s included', async (t) => {
  const f = await connectFixture(t)
  const session = (await f.canvas(['automation', 'start', '--name', 'agent'])).stdout.trim()
  f.automation.setPreset(session, 'unsafe')
  assert.equal((await f.canvas(['automation', 'terminals', 'take', f.terminalId('build')])).code, 0)
  const before = f.published.length
  assert.equal((await f.canvas(['automation', 'end'])).code, 0)
  const next = (await f.canvas(['automation', 'start', '--name', 'agent'])).stdout.trim()
  assert.equal(f.automation.locked(f.terminalId('build')), false)
  assert.deepEqual(
    f.published.slice(before).filter((item) => item.terminalId === f.terminalId('build')),
    [
      {
        terminalId: f.terminalId('build'),
        message: { type: 'automation', takeover: null, exclusive: false },
      },
    ],
    'the browsers on it may type again',
  )
  // A person taking it back is marked apart from a session letting it go.
  f.automation.setPreset(next, 'unsafe')
  assert.equal((await f.canvas(['automation', 'terminals', 'take', f.terminalId('build')])).code, 0)
  f.automation.setExclusive(target(f, 'build'), true)
  assert.deepEqual(f.published.at(-1), {
    terminalId: f.terminalId('build'),
    message: { type: 'automation', takeover: null, exclusive: true },
  })
  assert.deepEqual(
    f.marks.map((mark) => mark.label),
    [
      'taken over by agent',
      'released as agent ended',
      'taken over by agent',
      'taken back from agent',
    ],
    'the window’s recording marks each',
  )
})

test('automation: two agents in two panes of one window keep their own sessions', async (t) => {
  const f = await connectFixture(t)
  const first = (await f.canvas(['automation', 'start', '--name', 'one'])).stdout.trim()
  const second = (
    await f.canvas(['automation', 'start', '--name', 'two'], 'origin-second')
  ).stdout.trim()
  assert.ok(f.store.automation.session(first) && f.store.automation.session(second))
  assert.equal((await f.canvas(['automation', 'status'])).code, 0)
  assert.equal((await f.canvas(['automation', 'status'], 'origin-second')).code, 0)
  // Starting again in the first pane starts one more: the first goes on.
  const again = (await f.canvas(['automation', 'start', '--name', 'one'])).stdout.trim()
  assert.equal((await f.canvas(['automation', 'status', '--session', first])).code, 0)
  assert.ok(f.store.automation.session(second), 'the other pane keeps its session')
  assert.ok(f.store.automation.session(again))
  // Ended, the first session's CLI hears why, as long as the page keeps it.
  f.automation.revoke(first)
  assert.equal(
    (await f.canvas(['automation', 'status', '--session', first])).stderr,
    'canvas: this automation session has ended: a person ended it in Canvas\n',
  )
})

test('automation: losing a herdr connection takes every right on its terminals, whoever held it', async (t) => {
  const f = await connectFixture(t)
  const beta: Connection = { id: testConnectionId(), name: 'Beta', transport: 'local' }
  f.store.put('connection', beta)
  const session = (await f.canvas(['automation', 'start'])).stdout.trim()
  const betaRuntime = f.store.createRuntime({
    connectionId: beta.id,
    name: 'herdr',
    runtime: 'herdr',
  })
  const there = {
    terminalId: f.store.registerTerminal(betaRuntime.id, 'space', 'w1:t1', 'one'),
    connection: 'Beta',
    window: 'one',
  }
  f.store.automation.grant(session, there, 'read')
  f.store.automation.take(f.store.automation.session(session)!, there)
  const followed = f.follows.find((item) => item.connectionId === beta.id)
  assert.ok(followed, 'a connection any right points at is followed')
  followed.listener.failed(new Error('herdr went away'))
  assert.deepEqual(f.store.automation.grants(session), [])
  assert.equal(f.automation.locked(there.terminalId), false)
  assert.ok(f.store.automation.session(session), 'its session runs elsewhere and goes on')
  // A watch already broken when it is joined says nothing of what came after the break.
  f.watch.broken = true
  f.store.automation.grant(session, there, 'read')
  assert.equal(f.store.automation.granted(session, there, 'read'), true)
})

test('automation: a herdr watch closed for good, for any reason, is lost as a broken one is', async (t) => {
  const f = await connectFixture(t)
  const beta: Connection = { id: testConnectionId(), name: 'Beta', transport: 'local' }
  f.store.put('connection', beta)
  const session = (await f.canvas(['automation', 'start'])).stdout.trim()
  const betaRuntime = f.store.createRuntime({
    connectionId: beta.id,
    name: 'herdr',
    runtime: 'herdr',
  })
  const there = {
    terminalId: f.store.registerTerminal(betaRuntime.id, 'space', 'w1:t1', 'one'),
    connection: 'Beta',
    window: 'one',
  }
  const watching = () => f.follows.filter((item) => item.connectionId === beta.id && !item.disposed)
  // Its connections are released, as an edit that then fails releases them: nothing more is
  // watched there, and the connection is otherwise as it was.
  f.store.automation.grant(session, there, 'read')
  const first = watching()[0]!
  first.close()
  assert.deepEqual(f.store.automation.grants(session), [], 'nothing watched it meanwhile')
  assert.ok(f.store.automation.session(session), 'its session runs elsewhere and goes on')
  // A right there again is followed again, by a new watch.
  f.store.automation.grant(session, there, 'read')
  const [again] = watching().filter((item) => item !== first)
  assert.ok(again, 'followed anew')
  again.close()
  assert.deepEqual(f.store.automation.grants(session), [])
})

test('automation: “only this time” allows one of the requests waiting on it; the rest ask again', async (t) => {
  const f = await connectFixture(t)
  const session = (await f.canvas(['automation', 'start'])).stdout.trim()
  const reads = [
    f.canvas(['automation', 'terminals', 'read', f.terminalId('docs')]),
    f.canvas(['automation', 'terminals', 'read', f.terminalId('docs')]),
  ]
  const [first] = await prompted(f)
  f.automation.answer(first!.id, 'once')
  const [again] = await prompted(f)
  assert.notEqual(again!.id, first!.id, 'the other request is asked about anew')
  f.automation.answer(again!.id, 'deny')
  const codes = (await Promise.all(reads)).map((result) => result.code).sort()
  assert.deepEqual(codes, [0, 1])
  assert.ok(f.store.automation.session(session))
})

test('automation: a request whose CLI has gone takes no “only this time” from one still waiting', async (t) => {
  const f = await connectFixture(t)
  f.store.updateSettings({ automation: { promptSeconds: 5 } })
  await f.canvas(['automation', 'start'])
  const stop = new AbortController()
  const gone = f.canvas(
    ['automation', 'terminals', 'read', f.terminalId('docs')],
    'origin-pane',
    {},
    stop.signal,
  )
  const [prompt] = await prompted(f)
  // A read lists the connection three times (its pane, its session's terminal, its target), then
  // joins the question at once.
  let lists = 0
  const { promise: joined, resolve: listed } = Promise.withResolvers<void>()
  f.slow.listing = () => {
    if (++lists === 3) listed()
  }
  const live = f.canvas(['automation', 'terminals', 'read', f.terminalId('docs')])
  await joined
  await sleep(50)
  f.slow.listing = undefined
  stop.abort()
  await gone
  await sleep(50)
  f.automation.answer(prompt!.id, 'once')
  assert.equal((await live).code, 0, 'the one still waiting is the one allowed')
  assert.deepEqual(f.store.snapshot().automation.prompts, [], 'and nobody is asked again')
})

test('automation: an interrupted start replaces nothing', async (t) => {
  const f = await connectFixture(t)
  const kept = (await f.canvas(['automation', 'start'])).stdout.trim()
  // A start lists the connection twice: the CLI finds its pane, then the start reads it.
  let lists = 0
  const { promise: looking, resolve: listed } = Promise.withResolvers<void>()
  const { promise: atStart, resolve: reached } = Promise.withResolvers<void>()
  f.slow.listing = () => {
    if (++lists !== 2) return
    reached()
    return looking
  }
  const stop = new AbortController()
  const starting = f.canvas(['automation', 'start'], 'origin-pane', {}, stop.signal)
  await atStart
  stop.abort()
  await starting
  await sleep(50)
  listed()
  await sleep(50)
  assert.ok(f.store.automation.session(kept), 'the pane keeps its session')
  assert.deepEqual(
    f.store.automation.sessionsOf(f.connection.id).map((item) => item.id),
    [kept],
    'and no other starts',
  )
})

test('automation: View suspends one-time and persistent takeovers, including explicit grants', async (t) => {
  const f = await connectFixture(t)
  const session = (await f.canvas(['automation', 'start', '--name', 'agent'])).stdout.trim()
  f.automation.setPreset(session, 'unsafe')
  assert.equal((await f.canvas(['automation', 'terminals', 'take', f.terminalId('build')])).code, 0)
  f.automation.setPreset(session, 'view')
  assert.equal(f.automation.locked(f.terminalId('build')), false)
  assert.equal(f.marks.at(-1)?.label, 'released by agent, its rights changed')
  // View also ends a takeover a person allowed just once.
  f.automation.setPreset(session, 'assist')
  const taking = f.canvas(['automation', 'terminals', 'take', f.terminalId('docs')])
  const [prompt] = await prompted(f)
  f.automation.answer(prompt!.id, 'once')
  assert.equal((await taking).code, 0)
  const temporary = f.automation
    .sessionView(session)!
    .terminals.find((t) => t.terminalId === f.terminalId('docs'))
  assert.ok(temporary?.taken && temporary.once)
  assert.equal(temporary.access, null)
  f.automation.setPreset(session, 'view')
  assert.equal(f.automation.locked(f.terminalId('docs')), false)
  f.store.automation.grant(session, target(f, 'docs'), 'take')
  f.automation.setRule(session, 'notes.create', '', 'allow')
  assert.equal((await f.canvas(['automation', 'terminals', 'take', f.terminalId('docs')])).code, 1)
  assert.equal((await f.canvas(['automation', 'notes', 'create'])).code, 1)
  f.automation.setPreset(session, 'assist')
  assert.equal((await f.canvas(['automation', 'terminals', 'take', f.terminalId('docs')])).code, 0)
  // Who holds a window is said only to a session that may read it.
  const other = (await f.canvas(['automation', 'start'], 'build-pane')).stdout.trim()
  const blind = await f.canvas(
    ['automation', 'terminals', 'send', f.terminalId('docs'), 'x'],
    'build-pane',
  )
  assert.equal(blind.stderr, 'canvas: another automation session has taken this terminal over\n')
  f.automation.setPreset(other, 'view')
  const seeing = await f.canvas(
    ['automation', 'terminals', 'send', f.terminalId('docs'), 'x'],
    'build-pane',
  )
  assert.equal(seeing.stderr, 'canvas: taken over by "agent"\n')
})

test('automation: the page revokes a grant as the page lists it', async (t) => {
  const f = await connectFixture(t)
  const session = (await f.canvas(['automation', 'start'])).stdout.trim()
  f.store.automation.grant(session, target(f, 'docs'), 'read')
  f.store.addSession('fixture')
  const app = createApp(
    f.store,
    { username: 'fixture', passwordHash: 'unused' },
    {} as TerminalManager,
    { automation: f.automation },
  )
  const api = (path: string, body?: unknown) =>
    app.request(`http://localhost/api/automation${path}`, {
      method: body ? 'POST' : 'GET',
      headers: {
        Host: 'localhost',
        Origin: 'http://localhost',
        Authorization: 'Bearer fixture',
        'Content-Type': 'application/json',
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    })
  const page = (await (await api('/sessions?size=15')).json()) as {
    items: Array<{ id: string; grants: Array<Record<string, string>> }>
  }
  const [grant] = page.items.find((item) => item.id === session)!.grants
  // As the page sends it: the grant's identity, from the grant the page was given.
  const { terminalId, access } = grant!
  const revoked = await api(`/sessions/${session}/revoke-grant`, { terminalId, access })
  assert.equal(revoked.status, 200)
  assert.deepEqual(f.store.automation.grants(session), [])
})

test('automation: a broken watch on herdr ends its sessions with their rights; a person’s mark stays', async (t) => {
  const f = await connectFixture(t)
  const session = (await f.canvas(['automation', 'start'])).stdout.trim()
  f.automation.setPreset(session, 'unsafe')
  assert.equal((await f.canvas(['automation', 'terminals', 'take', f.terminalId('build')])).code, 0)
  f.store.automation.grant(session, target(f, 'docs'), 'read')
  f.automation.setExclusive(target(f, 'origin'), true)
  assert.equal(f.follows.length, 1, 'a herdr connection is followed while sessions run on it')
  f.follows[0]!.listener.failed(new Error('herdr went away'))
  await tick()
  assert.equal(f.store.automation.session(session), undefined)
  assert.equal(f.store.automation.endedBecause(session), 'lost')
  assert.equal(f.automation.locked(f.terminalId('build')), false)
  assert.deepEqual(f.store.automation.grants(session), [])
  assert.equal(f.store.automation.exclusive(target(f, 'origin')), true)
  assert.equal(f.follows[0]!.disposed, true, 'with no session left, nothing is followed')
  assert.equal(
    (await f.canvas(['automation', 'status', '--session', session])).stderr,
    'canvas: this automation session has ended: Canvas lost its connection to the terminals\n',
  )
  // Nothing follows herdr while Canvas is stopped: a restart ends its sessions too.
  const again = (await f.canvas(['automation', 'start'])).stdout.trim()
  const restarted = f.restart()
  t.after(() => restarted[Symbol.dispose]())
  assert.equal(f.store.automation.endedBecause(again), 'lost')
  assert.equal(f.store.automation.exclusive(target(f, 'origin')), true)
})

test('automation: every running session shows, only ended ones page, and each session has its own page', async (t) => {
  const f = await connectFixture(t)
  f.store.updateSettings({ automation: { sessionLimit: 32 } })
  const ids: string[] = []
  for (let index = 0; index < 20; index++)
    ids.push((await f.canvas(['automation', 'start'], null)).stdout.trim())
  // Two ended, so the history needs more than one page of one.
  f.automation.revoke(ids.at(-1)!)
  f.automation.revoke(ids.at(-2)!)
  const first = f.automation.sessions({ size: 1 })
  // Live state never pages: all 18 that run are here, above this page's one ended session.
  assert.deepEqual([first.total, first.page, first.items.length], [2, 1, 19])
  assert.equal(first.items[0]!.id, ids.at(-3), 'the newest that runs leads')
  assert(first.items.at(-1)!.ended, 'the ended one follows those that run')
  const last = f.automation.sessions({ size: 1, page: 2 }).items
  assert.equal(last.length, 19, 'the running sessions are on every page')
  assert(last.at(-1)!.ended, 'and the next page ends with the other ended session')
  // Both ended sessions are between the pages, each once, both revoked.
  const shown = [...first.items, ...last].filter((item) => item.ended)
  assert.deepEqual(
    shown.map((item) => [item.id, item.ended?.reason]).sort(),
    [ids.at(-1)!, ids.at(-2)!].map((id) => [id, 'revoked']).sort(),
  )
  const alone = f.automation.sessionView(ids[0]!)
  assert.deepEqual(
    alone?.timeline.flatMap((dot) => dot.rows).map((row) => row.kind === 'event' && row.event),
    ['start'],
  )
  assert.equal(f.automation.sessionView('cvs_000000000000'), undefined)
})

test('automation: a session ends when its pane closes, and a pane nobody lists is outside any', async (t) => {
  const f = await connectFixture(t)
  const second = (
    await f.canvas(['automation', 'start', '--name', 'two'], 'origin-second')
  ).stdout.trim()
  assert.equal(f.store.automation.session(second)?.terminalId, f.terminalId('origin'))
  // The pane closes; its window stays.
  const origin = f.windows[0]!
  origin.panes = origin.panes.filter((pane) => pane.id !== 'origin-second')
  const old = await f.canvas(['automation', 'status', '--session', second])
  assert.equal(old.stderr, 'canvas: this automation session has ended: its terminal closed\n')
  // A pane the connection does not list says nothing of where a session starts.
  const ghosts = await Promise.all(
    ['one', 'two'].map(async (name) =>
      (await f.canvas(['automation', 'start', '--name', name], 'ghost-pane')).stdout.trim(),
    ),
  )
  assert.deepEqual(
    ghosts.map((id) => {
      const session = f.store.automation.session(id)!
      return [session.pane, session.terminalId]
    }),
    [
      ['', undefined],
      ['', undefined],
    ],
    'both start outside any pane, neither replacing the other',
  )
})

test('automation: a takeover idles from its last input; a send waiting on its outcome reads on', async (t) => {
  const f = await connectFixture(t)
  const session = (await f.canvas(['automation', 'start'])).stdout.trim()
  f.automation.setPreset(session, 'unsafe')
  assert.equal((await f.canvas(['automation', 'terminals', 'take', f.terminalId('build')])).code, 0)
  f.store.updateSettings({ automation: { takeoverIdleMinutes: 1, sessionIdleHours: 1 } })
  const longAgo = () => {
    f.store.db.prepare('UPDATE automation_takeovers SET active_at=?').run(Date.now() - 7_200_000)
    f.store.db.prepare('UPDATE automation_sessions SET active_at=?').run(Date.now() - 7_200_000)
  }
  // Input on its way keeps the takeover, however long the runtime takes to type it.
  let typed!: () => void
  f.slow.send = new Promise((resolve) => (typed = resolve))
  let reached = new Promise<void>((resolve) => (f.slow.reached = resolve))
  let finish!: () => void
  f.slow.wait = new Promise((resolve) => (finish = resolve))
  const sending = f.canvas([
    'automation',
    'terminals',
    'send',
    '--wait',
    f.terminalId('build'),
    'make',
  ])
  await reached
  longAgo()
  f.automation.sweep()
  assert.equal(f.automation.locked(f.terminalId('build')), true)
  // Typed, what remains is a wait, which holds nothing: idle, the takeover goes.
  reached = new Promise<void>((resolve) => (f.slow.reached = resolve))
  typed()
  for (let i = 0; i < 100 && !f.calls.some((call) => call.op === 'send'); i++) await sleep(10)
  longAgo()
  f.automation.sweep()
  assert.equal(f.automation.locked(f.terminalId('build')), false)
  assert.ok(f.store.automation.session(session), 'a session at work is not idle')
  // Its preset lets it read, so its wait goes on.
  finish()
  const sent = await sending
  assert.equal(sent.code, 0, sent.stderr)
  assert.equal(f.calls.filter((call) => call.op === 'send').length, 1)
})

test('automation: input is counted where it happens, and whatever stops it after says it went', async (t) => {
  const f = await connectFixture(t)
  const session = (await f.canvas(['automation', 'start'])).stdout.trim()
  f.automation.setPreset(session, 'unsafe')
  assert.equal((await f.canvas(['automation', 'terminals', 'take', f.terminalId('build')])).code, 0)
  // The runtime breaks once it has typed: the CLI must not think nothing went, and the log knows.
  f.slow.fails = true
  const broke = await f.canvas(['automation', 'terminals', 'send', f.terminalId('build'), 'make'])
  assert.equal(broke.code, 1)
  assert.equal(
    broke.stderr,
    'canvas: sent, then interrupted: Canvas could not complete this request\n',
  )
  const writes = () =>
    f.store.automation
      .timeline(session)
      .flatMap((row) => (row.kind === 'activity' ? row.terminals : []))
      .reduce((sum, item) => sum + item.writes, 0)
  assert.equal(writes(), 1)
  f.slow.fails = false
  // A take whose CLI went away while its target was looked up takes nothing. A take lists the
  // connection three times: the CLI finds the pane, the session its terminal, and the target.
  const other = (await f.canvas(['automation', 'start'], 'docs-pane')).stdout.trim()
  f.automation.setPreset(other, 'unsafe')
  let lists = 0
  const { promise: looking, resolve: listed } = Promise.withResolvers<void>()
  const { promise: atTarget, resolve: reached } = Promise.withResolvers<void>()
  f.slow.listing = () => {
    if (++lists !== 3) return
    reached()
    return looking
  }
  const stop = new AbortController()
  const taking = f.canvas(
    ['automation', 'terminals', 'take', f.terminalId('origin')],
    'docs-pane',
    {},
    stop.signal,
  )
  await atTarget
  stop.abort()
  await taking
  await sleep(50)
  listed()
  await sleep(50)
  assert.equal(f.automation.locked(f.terminalId('origin')), false)
})

test('automation: a wait holds no takeover, and stops when the session may no longer read', async (t) => {
  const f = await connectFixture(t)
  const session = (await f.canvas(['automation', 'start'])).stdout.trim()
  f.automation.setPreset(session, 'unsafe')
  assert.equal((await f.canvas(['automation', 'terminals', 'take', f.terminalId('build')])).code, 0)
  f.store.updateSettings({ automation: { takeoverIdleMinutes: 1 } })
  let finish!: () => void
  f.slow.wait = new Promise((resolve) => (finish = resolve))
  let reached = new Promise<void>((resolve) => (f.slow.reached = resolve))
  const waiting = f.canvas([
    'automation',
    'terminals',
    'wait',
    f.terminalId('build'),
    '--timeout',
    '86400',
  ])
  await reached
  f.store.db.prepare('UPDATE automation_takeovers SET active_at=?').run(Date.now() - 7_200_000)
  f.automation.sweep()
  assert.equal(f.automation.locked(f.terminalId('build')), false, 'waiting is not input')
  // The session's preset goes down while it waits: it may no longer read, and the wait ends.
  f.automation.setPreset(session, 'assist')
  const stopped = await waiting
  assert.equal(stopped.code, 1)
  assert.equal(
    stopped.stderr,
    'canvas: it may no longer read this terminal; its rights changed in Canvas\n',
  )
  // A read a person allowed once stays allowed, whatever its session's rights do meanwhile.
  f.store.updateSettings({ automation: { promptSeconds: 30 } })
  reached = new Promise<void>((resolve) => (f.slow.reached = resolve))
  const once = f.canvas(['automation', 'terminals', 'wait', f.terminalId('docs')])
  for (let i = 0; i < 100 && !f.store.snapshot().automation.prompts.length; i++) await sleep(10)
  f.automation.answer(f.store.snapshot().automation.prompts[0]!.id, 'once')
  await reached
  f.automation.setPreset(session, 'view')
  f.automation.setPreset(session, 'assist')
  finish()
  assert.equal((await once).code, 0)
})

test('workspace: explicit management covers only the new canvas, and undo preserves later human moves', async (t) => {
  const f = await connectFixture(t)
  const start = (await f.canvas(['automation', 'start'])).stdout.trim()
  const invoke = async (...args: string[]) => {
    const result = await f.canvas(['automation', ...args])
    assert.equal(result.code, 0, result.stderr)
    return JSON.parse(result.stdout)
  }
  const creating = invoke('canvases', 'create', '--name', 'Review', '--manage')
  const [prompt] = await prompted(f)
  assert.equal(prompt!.operation, 'canvases.manage')
  f.automation.answer(prompt!.id, 'once')
  const { id } = await creating
  const refused = await f.canvas(['automation', 'notes', 'create', '--canvas', id, '--manage'])
  assert.match(refused.stderr, /canvases take/)
  await invoke('canvases', 'take', id)
  const [a, b] = await Promise.all(
    ['build', 'docs'].map(
      async (name) => (await invoke('canvases', 'add', id, f.terminalId(name))).affected[0],
    ),
  )
  await invoke('canvases', 'release', id)
  await invoke('canvases', 'take', id)
  const nodes = JSON.stringify([
    { id: a, x: 120 },
    { id: b, x: 150 },
  ])
  await invoke('canvases', 'layout', id, '--cards', nodes)
  f.store.applyLayout(id, [{ id: b, x: 300 }])
  assert.equal((await f.canvas(['automation', 'canvases', 'layout', id, '--cards', nodes])).code, 1)
  await invoke('canvases', 'release', id)
  assert.deepEqual(f.automation.stopEdit({ kind: 'canvas', id, sessionId: start, undo: true }), {
    restored: 1,
    skipped: 1,
  })
  const { canvas } = await invoke('canvases', 'show', id)
  assert.deepEqual(
    Object.fromEntries(canvas.cards.map((n: { id: string; x: number }) => [n.id, n.x])),
    { [a]: 80, [b]: 300 },
  )
  await invoke('canvases', 'take', id)
  await invoke('canvases', 'layout', id, '--cards', JSON.stringify([{ id: a, x: 200 }]))
  f.store.addSession('browser')
  const removal = f.store.removeCard(id, a, 'browser')!
  f.store.restoreCard(id, removal.undo!.token, 'browser')
  const { canvas: restored } = await invoke('canvases', 'show', id)
  assert.equal(restored.cards.find((card: { id: string }) => card.id === a).changed, true)
  await invoke('canvases', 'release', id)
  await invoke('canvases', 'release', id)
  assert.deepEqual(f.automation.stopEdit({ kind: 'canvas', id, sessionId: start, undo: true }), {
    restored: 0,
    skipped: 1,
  })
})

test('workspace: managing a new note grants only that note and records its own name', async (t) => {
  const f = await connectFixture(t)
  const run = (...args: string[]) => f.canvas(['automation', ...args])
  const session = (await run('start')).stdout.trim()
  f.automation.setPreset(session, 'auto')
  const canvas = JSON.parse(
    (await run('canvases', 'create', '--name', 'Review', '--manage')).stdout,
  )
  assert.equal((await run('canvases', 'take', canvas.id)).code, 0)
  const created = await run(
    'notes',
    'create',
    '--canvas',
    canvas.id,
    '--name',
    'Tasks',
    '--text',
    '- [ ] Publish',
    '--manage',
  )
  assert.equal(created.code, 0, created.stderr)
  const { id, version } = JSON.parse(created.stdout)
  const audit = f.automation.sessionView(session)!.timeline.flatMap((dot) => dot.rows)
  assert.ok(
    audit.some(
      (row) =>
        row.kind === 'event' &&
        row.event === 'operation' &&
        row.objectId === id &&
        row.label === 'Tasks' &&
        row.result === 'ok',
    ),
  )
  assert.equal((await run('notes', 'append', id, '--text', 'Follow up')).code, 0)
  assert.equal(f.store.automation.rule(session, 'notes.append', canvas.id), undefined)
  f.automation.setRule(session, 'notes.undo', id, 'ask')
  const undo = run('notes', 'undo', id)
  const [prompt] = await prompted(f)
  assert.equal((await run('notes', 'append', id, '--text', 'Next')).code, 0)
  f.automation.answer(prompt!.id, 'once')
  assert.match((await undo).stderr, /no change is available/)
  assert.ok(f.store.note(id)?.content.endsWith('Next'))
  f.automation.setRule(session, 'notes.check', id, 'ask')
  const stale = await run(
    'notes',
    'check',
    id,
    '--version',
    version,
    '--line',
    '1',
    '--checked',
    'true',
  )
  assert.match(stale.stderr, /changed/)
  assert.equal(f.store.snapshot().automation.prompts.length, 0)
})

test('workspace: drafts append a private section and note rewrites need takeover even in Unsafe', async (t) => {
  const f = await connectFixture(t)
  const session = (await f.canvas(['automation', 'start'])).stdout.trim()
  f.automation.setPreset(session, 'unsafe')
  const terminal = f.terminalId('build')
  f.store.updateComposer(target(f, 'build'), 'private')
  const show = ['automation', 'composer', 'show', terminal]
  const edit = ['automation', 'composer', 'append', terminal, '--text', 'draft']
  assert.equal((await f.canvas(edit)).code, 1)
  f.automation.setPreset(session, 'view')
  assert.equal((await f.canvas(show)).code, 1)
  f.automation.setPreset(session, 'auto')
  assert.equal(JSON.parse((await f.canvas(show)).stdout).content, 'private')
  f.automation.setPreset(session, 'unsafe')
  assert.equal((await f.canvas(['automation', 'terminals', 'take', terminal])).code, 0)
  f.automation.setRule(session, 'composer', terminal, 'deny')
  assert.equal((await f.canvas(show)).code, 1)
  assert.equal((await f.canvas(edit)).code, 1)
  f.automation.setRule(session, 'composer', terminal, null)
  const append = await f.canvas(edit)
  assert.equal(append.code, 0, append.stderr)
  assert.doesNotMatch(append.stdout, /private/u)
  assert.equal(f.store.composer(target(f, 'build'))?.content, 'private\n\uFFFC---\uFFFC\ndraft')
  const seen = JSON.parse((await f.canvas(['automation', 'composer', 'show', terminal])).stdout)
  assert.equal(seen.content, f.store.composer(target(f, 'build'))?.content)
  f.store.updateComposer(target(f, 'build'), '')
  f.store.updateComposer(target(f, 'build'), 'new')
  const current = f.store.updateComposer(target(f, 'build'), 'newer')
  assert.equal(seen.version, current.version)
  const stale = await f.canvas([
    'automation',
    'composer',
    'set',
    terminal,
    '--version',
    String(seen.version),
    '--draft',
    seen.draft,
    '--text',
    'old',
  ])
  assert.equal(stale.code, 1)
  assert.equal(f.store.composer(target(f, 'build'))?.content, 'newer')
  assert.equal(
    (await f.canvas(['automation', 'terminals', 'take', f.terminalId('origin')])).code,
    1,
  )
  assert(await f.automation.setGrant(session, target(f, 'build'), 'deny'))
  assert.equal((await f.canvas(['automation', 'recording', 'status', terminal])).code, 1)
  assert(await f.automation.setGrant(session, target(f, 'build'), null))
  assert.equal((await f.canvas(['automation', 'recording', 'status', terminal])).code, 0)
  const creating = await f.canvas(['automation', 'notes', 'create', '--text=- [ ] test'])
  assert.equal(creating.code, 0, creating.stderr)
  const { id, version } = JSON.parse(creating.stdout)
  const rewrite = ['automation', 'notes', 'edit', id, '--text', 'done', '--version', version]
  assert.equal((await f.canvas(rewrite)).code, 1)
  const check = await f.canvas([
    'automation',
    'notes',
    'check',
    id,
    '--line',
    '1',
    '--checked',
    'true',
    '--version',
    version,
  ])
  assert.equal(check.code, 0, check.stderr)
  assert.equal((await f.canvas(['automation', 'notes', 'take', id])).code, 0)
  assert.equal((await f.canvas(rewrite)).code, 1)
  rewrite[rewrite.length - 1] = JSON.parse(check.stdout).version
  assert.equal((await f.canvas(rewrite)).code, 0)
  assert.equal((await f.canvas(['automation', 'notes', 'undo', id])).code, 0)
  assert.equal(
    JSON.parse((await f.canvas(['automation', 'notes', 'read', id])).stdout).content,
    '- [x] test',
  )
})

test('workspace: a device history approval does not grant live views or survive revocation', async (t) => {
  const f = await connectFixture(t)
  const run = (...args: string[]) => f.canvas(['automation', ...args])
  const session = (await run('start')).stdout.trim()
  const id = 'cvd_111111111111'
  f.store.addSession('browser')
  using page = f.store.presence.open('browser', () => {})
  const canvas = { id: 'overview', name: 'Overview' }
  const note = { kind: 'note', id: 'cvn_111111111111', name: 'Private' } as const
  const visit = (card?: typeof note) =>
    f.store.presence.update('browser', {
      pageKey: page.pageKey,
      profile: { id, name: 'Desk', color: '#111111', avatar: 'data:image/png;base64,AAAA' },
      view: { canvas, card, width: 600, height: 400 },
      interaction: true,
    })
  visit()
  visit(note)
  f.automation.setRule(session, 'presence', '', 'deny')
  const show = run('devices', 'show', id)
  const [prompt] = await prompted(f)
  assert.equal(prompt!.operation, 'devices.history')
  assert.equal(prompt!.scope, '')
  f.automation.answer(prompt!.id, 'session')
  const detail = JSON.parse((await show).stdout).device
  assert.deepEqual(detail.recent[0].card, note)
  assert.equal(detail.views, undefined)
  f.automation.setRule(session, 'notes.read', note.id, 'deny')
  const restricted = [{ restricted: true }]
  assert.deepEqual(JSON.parse((await run('devices', 'show', id)).stdout).device.recent, restricted)
  const history = async (...args: string[]) =>
    JSON.parse((await run('devices', 'history', id, ...args)).stdout)
  const first = await history('--limit', '1')
  assert.deepEqual(first.items, restricted)
  assert.deepEqual((await history('--before', String(first.next))).items[0].canvas, canvas)
  f.store.updateSettings({ devices: { historyHours: 0 } })
  assert.deepEqual(await history(), { historyEnabled: false, items: [] })
  f.automation.setRule(session, 'devices.history', '', 'deny')
  assert.equal((await run('devices', 'history', id)).code, 1)
  f.automation.setRule(session, 'presence', '', 'allow')
  const live = JSON.parse((await run('presence')).stdout).devices[0]
  assert.deepEqual(live.views, restricted)
  assert.equal(live.recent, undefined)
})
