import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { writeFile } from 'node:fs/promises'
import { connectFixture } from './test-connect.ts'
import { createTestConnection, createTestRuntime } from './test-runtime.ts'

const other = 'cvt_x5q2m8r4k7ab'

/** A machine whose browser shows every window, and `canvas doctor` as an agent there reads it. */
async function doctorFixture(t: TestContext) {
  const f = await connectFixture(t)
  f.state.browser = { captureBase: 'https://canvas.example/api/' }
  // Every command here descends from this process, as one typed in a pane does from its shell.
  f.state.shellPid = process.pid
  const doctor = async (
    args: string[] = [],
    env: NodeJS.ProcessEnv = {},
    pane: string | null = 'origin-pane',
  ) => {
    const { code, stdout, stderr } = await f.canvas(['doctor', ...args], pane, env)
    assert.equal(stderr, '')
    return { code, ...JSON.parse(stdout) }
  }
  return { ...f, doctor }
}

test('doctor names the terminal, connection, runtime and what is allowed', async (t) => {
  const f = await doctorFixture(t)
  const report = await f.doctor()
  assert.equal(report.code, 0)
  assert.deepEqual(report.problems, [])
  assert.deepEqual(report.connection, { id: f.connection.id, name: 'Alpha' })
  assert.deepEqual(report.runtime, { id: f.runtime.id, kind: 'herdr' })
  assert.deepEqual(report.terminal, {
    id: f.terminalId('origin'),
    name: 'agent',
    from: ['HERDR_SOCKET_PATH', 'HERDR_PANE_ID'],
  })
  assert.deepEqual(report.capture, { available: true })
  assert.deepEqual(report.allowed, {
    filePreview: true,
    webPreview: true,
    assets: 'all',
    automation: true,
  })
})

test('doctor says when a command and its terminal do not belong together', async (t) => {
  const f = await doctorFixture(t)
  const [origin, build] = [f.terminalId('origin'), f.terminalId('build')]
  const mismatch = await f.doctor([], { CANVAS_TERMINAL: build })
  assert.equal(mismatch.code, 0)
  assert.equal(mismatch.terminal.id, build)
  assert.deepEqual(mismatch.terminal.from, ['CANVAS_TERMINAL'])
  assert.deepEqual(mismatch.problems, [
    `This command runs in "agent" (\`${origin}\`), but \`CANVAS_TERMINAL\` names "build". Unset it if that is wrong.`,
  ])
  // Named for this one command, another terminal is what was meant.
  const flagged = await f.doctor(['--terminal', build], { CANVAS_TERMINAL: origin })
  assert.deepEqual([flagged.terminal.id, flagged.problems], [build, []])

  const shell = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'])
  t.after(() => shell.kill())
  f.state.shellPid = shell.pid
  const shared = await f.doctor()
  assert.equal(shared.code, 0)
  assert.deepEqual(shared.problems, [
    'This command does not run under the shell of "agent". If that is not your terminal, pass `--terminal ID`.',
  ])
  // The variables of a pane this command does not run in prove nothing about the terminal named.
  assert.deepEqual((await f.doctor([], { CANVAS_TERMINAL: build })).problems, [])

  f.state.shellPid = undefined
  assert.deepEqual((await f.doctor()).problems, [], 'a runtime that does not say is not guessed at')
})

test('doctor explains every terminal it cannot use, and no other command goes on', async (t) => {
  const f = await doctorFixture(t)
  await writeFile(join(f.work, 'notes.md'), '# Notes')
  const elsewhere = createTestRuntime(f.store, createTestConnection(f.store, { name: 'Beta' }), {
    runtime: 'hc',
  })
  const theirs = f.store.directory.register(elsewhere.id, 'space', 'docs', 'Private')
  const unknown = (id: string) =>
    `No open terminal on "Alpha" has the ID \`${id}\`. Copy the ID from the menu of a terminal on this machine.`
  const notId = (from: string) =>
    `\`${from}\` is not a terminal ID. IDs look like \`cvt_x5q2m8r4k7ab\`.`
  const core = { HC_TERMINAL_SOCKET: '/tmp/core.sock', HC_TERMINAL_ID: 't1' }
  for (const [options, env, message] of [
    [[], { CANVAS_TERMINAL: other }, unknown(other)],
    [['--terminal', theirs], {}, unknown(theirs)],
    [['--terminal', 'w1:p1'], {}, notId('--terminal')],
    [['--terminal', ''], {}, notId('--terminal')],
    [[], { CANVAS_TERMINAL: 'agent' }, notId('CANVAS_TERMINAL')],
    [
      [],
      { HERDR_PANE_ID: 'gone' },
      'Canvas has no terminal for pane `gone`. It may have closed, or its runtime is not added to this connection.',
    ],
    [
      [],
      { HERDR_SOCKET_PATH: '' },
      '`HERDR_PANE_ID` is set but `HERDR_SOCKET_PATH` is not. Pass both, or `--terminal ID`.',
    ],
    [
      [],
      core,
      'Both herdr and Core are set. Choose with `--origin-runtime`, or pass `--terminal ID`.',
    ],
  ] as const) {
    const report = await f.doctor([...options], env)
    assert.deepEqual([report.code, report.problems], [1, [message]])
    assert.equal(report.terminal, undefined)
    assert.equal(report.connection.name, 'Alpha', 'the rest is still said')
    for (const command of [
      ['open', 'notes.md'],
      ['assets', 'push', 'notes.md'],
      ['automation', 'start'],
    ]) {
      // Only a start in a pane Canvas does not list goes on, as one outside any pane.
      if (command[0] === 'automation' && 'HERDR_PANE_ID' in env) continue
      const [name, ...rest] = command
      const at = name === 'open' ? 1 : 2
      const all = [name!, ...rest]
      const result = await f.canvas(
        [...all.slice(0, at), ...options, ...all.slice(at)],
        undefined,
        env,
      )
      assert.deepEqual([result.code, result.stdout], [1, ''], all.join(' '))
      assert.ok(result.stderr.endsWith(`canvas: ${message}\n`), result.stderr)
    }
  }
  assert.deepEqual(f.store.automation.sessions(), [])
  assert.equal((await f.canvas(['assets', 'ls', '--all'])).stdout, '')

  // A closed terminal is as unknown as one that never was.
  const docs = f.terminalId('docs')
  f.windows.splice(
    f.windows.findIndex(({ id }) => id === 'docs'),
    1,
  )
  const closed = await f.doctor(['--terminal', docs])
  assert.deepEqual([closed.runtime, closed.problems], [undefined, [unknown(docs)]])

  f.state.status = 'offline'
  const offline = await f.doctor()
  assert.deepEqual(
    [offline.code, offline.problems],
    [1, ['herdr is offline, so its terminals cannot be checked.']],
  )
  f.state.online = false
  const disconnected = await f.doctor()
  assert.deepEqual(
    [disconnected.code, disconnected.problems],
    [1, ['`canvas connect` is not running on this machine. Start it, keep it running and retry.']],
  )
  // Outside any pane no terminal was asked for, so nothing asked for failed.
  assert.equal((await f.doctor([], {}, null)).code, 0)
})

test('doctor finds the terminal and the pane in one listing of their runtime', async (t) => {
  const f = await doctorFixture(t)
  let listings = 0
  f.slow.listing = () => void listings++
  const { problems } = await f.doctor([], { CANVAS_TERMINAL: f.terminalId('build') })
  assert.equal(problems.length, 1, 'both the terminal named and the pane were looked for')
  assert.equal(listings, 1)
})

test('a command that works without a terminal still uses the one it is told', async (t) => {
  const f = await doctorFixture(t)
  await writeFile(join(f.work, 'notes.md'), '# Notes')
  const build = f.terminalId('build')
  const none = await f.doctor([], {}, null)
  assert.equal(none.code, 0)
  assert.deepEqual(none.problems, [
    "No terminal found. Pass `--terminal ID`; the user can copy it from the terminal's menu.",
  ])
  const pushed = await f.canvas(['assets', 'push', '--terminal', build, 'notes.md'], null)
  assert.equal(f.store.assets.get(pushed.stdout.trim())?.terminalId, build, pushed.stderr)
  const started = await f.canvas(['automation', 'start'], null, { CANVAS_TERMINAL: build })
  const session = f.store.automation.session(started.stdout.trim())!
  assert.deepEqual([session.terminalId, session.pane], [build, ''], started.stderr)
  // Its ID is not said to a terminal that did not start it.
  f.store.updateSettings({ automation: { sessionLimit: 1 } })
  const refused = await f.canvas(['automation', 'start'], null, {
    CANVAS_TERMINAL: f.terminalId('docs'),
  })
  assert.doesNotMatch(refused.stderr, new RegExp(session.id, 'u'))
})

test('doctor says why the terminal cannot show an application, which is no failure', async (t) => {
  const f = await doctorFixture(t)
  const terminalId = f.terminalId('origin')
  const { browser } = f.state
  const capture = async () => {
    const { code, capture, problems } = await f.doctor()
    assert.equal(code, 0)
    return [capture.available, problems]
  }
  f.state.browser = undefined
  assert.deepEqual(await capture(), [
    false,
    ['"agent" is not in use in any browser. Ask the user to open it in Canvas and click in it.'],
  ])
  f.state.browser = browser
  f.store.access.addSession('browser')
  const lease = f.captures.prepareCapture(f.connection, {
    publicBase: browser!.captureBase!,
    terminalId,
    session: 'browser',
    port: 4000,
    title: 'Dashboard',
  })
  const busy =
    'This terminal is in use by "Dashboard". Stop that app first, or use another terminal.'
  assert.deepEqual(await capture(), [false, [busy]])
  const refused = await f.canvas(['capture', '--', process.execPath, '-e', ''])
  assert.equal(refused.stderr, `canvas: ${busy}\n`)
  lease.close()
  assert.deepEqual(await capture(), [true, []])
  f.setCli({ webPreview: false })
  assert.deepEqual(await capture(), [
    false,
    ['Web preview is off for this connection. The user can turn it on in Edit connection › CLI.'],
  ])
})

test('doctor shows the automation session every command here would use', async (t) => {
  const f = await doctorFixture(t)
  const id = (await f.canvas(['automation', 'start', '--name', 'Review'])).stdout.trim()
  f.automation.setGrant(id, { terminalId: f.terminalId('docs') }, 'read')
  const activeAt = f.store.automation.session(id)!.activeAt
  const shown = await f.doctor([], { CANVAS_AUTOMATION_SESSION: id })
  assert.equal(shown.code, 0)
  assert.deepEqual(
    [shown.session.id, shown.session.origin.id, shown.session.grants[0].id],
    [id, f.terminalId('origin'), f.terminalId('docs')],
  )
  assert.equal(f.store.automation.session(id)!.activeAt, activeAt, 'asking is not activity')
  assert.equal((await f.doctor()).session, undefined)

  const missing = await f.doctor(['--session', 'cvs_111111111111'])
  assert.equal(missing.code, 1)
  assert.deepEqual(missing.problems, [
    'No such automation session on this connection; canvas automation start begins one.',
  ])
  assert.equal(missing.terminal.name, 'agent', 'the terminal is still said')
  const malformed = await f.doctor(['--session', 'review'])
  assert.deepEqual(
    [malformed.code, malformed.problems],
    [1, ['--session is not a session ID from canvas automation start.']],
  )
  f.setCli({ automation: false })
  assert.deepEqual((await f.doctor(['--session', id])).problems, [
    'Automation is off for this connection. The user can turn it on in Edit connection › CLI.',
  ])
})
