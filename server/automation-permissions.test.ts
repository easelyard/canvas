import { PassThrough } from 'node:stream'
import { setTimeout as sleep } from 'node:timers/promises'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { idPattern } from '../shared/ids.ts'
import { automationFixture, prompted, target } from './test-automation.ts'

test('reads ask a person, each answer applies as named, and silence denies', async (t) => {
  const f = await automationFixture(t)
  f.store.updateSettings({ automation: { promptSeconds: 5 } })
  const started = await f.run(['start', '--name', 'builder'])
  assert.equal(started.code, 0, started.stderr)
  const session = started.stdout.trim()
  assert.match(session, idPattern('session'))
  assert.equal(
    started.stderr,
    `canvas: session ${session}; use --session ${session} or CANVAS_AUTOMATION_SESSION=${session}\n`,
  )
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
  const ls = await f.run(['terminals', 'ls'])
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
  let reading = f.read('build')
  let [prompt] = await prompted(f)
  assert.deepEqual(
    [prompt!.name, prompt!.terminalId, prompt!.access],
    ['builder', f.terminalId('build'), 'read'],
  )
  assert.ok(f.automation.answer(prompt!.id, 'deny'))
  let read = await reading
  assert.equal(read.code, 1)
  assert.match(read.stderr, /a person denied/u)
  assert.deepEqual(f.calls, [], 'a denied read never reaches the terminal')

  // Once: this read only.
  reading = f.run(['terminals', 'read', f.terminalId('build'), '--lines', '5'])
  ;[prompt] = await prompted(f)
  f.automation.answer(prompt!.id, 'once')
  read = await reading
  assert.equal(read.code, 0, read.stderr)
  assert.equal(read.stdout, 'screen of build-pane\n')
  assert.deepEqual(f.calls.at(-1), { op: 'read', terminal: 'build-pane', lines: 5 })

  // This terminal for the session: asks no more for it, but still asks for another.
  reading = f.read('build')
  ;[prompt] = await prompted(f)
  f.automation.answer(prompt!.id, 'session')
  assert.equal((await reading).code, 0)
  assert.equal((await f.read('build')).code, 0)
  const listed = JSON.parse((await f.run(['terminals', 'ls'])).stdout)
  assert.deepEqual(
    listed.terminals.map((item: { path: string }) => item.path),
    ['Alpha/herdr/agent', 'Alpha/herdr/build', 'Alpha/herdr/docs'],
    'ls still names every terminal, whatever the session may read',
  )
  // No answer in time: denied, saying it was the deadline, not a person.
  t.mock.timers.enable({ apis: ['setTimeout'] })
  reading = f.read('docs')
  ;[prompt] = await prompted(f)
  assert.equal(prompt!.terminalId, f.terminalId('docs'))
  t.mock.timers.tick(5000)
  read = await reading
  assert.equal(read.code, 1)
  assert.match(read.stderr, /nobody answered/u)
  assert.deepEqual(f.store.snapshot().automation.prompts, [])
  const expired = f.store.automation.log
    .timeline(session)
    .find((row) => row.kind === 'event' && row.event === 'answer' && row.answer === 'expired')
  assert.ok(expired, 'its timeline says it expired')
})

test('preset from a prompt covers every terminal; only a takeover lets a session type', async (t) => {
  const f = await automationFixture(t)
  const session = await f.start()
  const typed = await f.run(['terminals', 'send', f.terminalId('build'), 'make'])
  assert.equal(typed.code, 1)
  assert.match(typed.stderr, /take this terminal over first/u)

  const taking = f.run(['terminals', 'take', f.terminalId('build')])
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

  const sent = await f.run(['terminals', 'send', f.terminalId('build'), 'make test', '--json'])
  assert.equal(sent.code, 0, sent.stderr)
  assert.deepEqual(JSON.parse(sent.stdout), { sent: true }, 'the answer is the input, not a status')
  assert.deepEqual(f.calls.at(-1), {
    op: 'send',
    terminal: 'build-pane',
    text: 'make test',
    caller: `canvas:${session}`,
  })
  assert.equal((await f.run(['terminals', 'keys', f.terminalId('build'), 'ctrl+c'])).code, 0)
  assert.equal(
    (await f.run(['terminals', 'interrupt', f.terminalId('build')])).stdout,
    '{"key":"ctrl+c","outcome":"stopped"}\n',
  )
  // Preset read-write reads anything without asking.
  assert.equal((await f.read('docs')).code, 0)
  const waited = await f.run(['terminals', 'wait', f.terminalId('build')])
  assert.deepEqual(JSON.parse(waited.stdout), { ended: true, reason: 'status', status: 'idle' })

  const activity = f.store.automation.log.timeline(session).find((row) => row.kind === 'activity')
  assert.deepEqual(
    activity?.kind === 'activity' &&
      activity.terminals.map(({ window, reads, writes }) => [window, reads, writes]),
    [
      ['build', 1, 3],
      ['docs', 1, 0],
    ],
  )

  const { session: state } = JSON.parse((await f.run(['status'])).stdout)
  const [held] = state.takeovers
  assert.equal(held.id, f.terminalId('build'))
  assert.equal((await f.run(['terminals', 'release', held.id])).code, 0)
  assert.equal(f.automation.locked(f.terminalId('build')), false)
})

test('a takeover is exclusive across sessions, and a kept window refuses it outright', async (t) => {
  const f = await automationFixture(t)
  const first = await f.start({ name: 'first' })
  // Another terminal of the connection starts its own session.
  const second = await f.start({ name: 'second', pane: 'docs-pane' })
  for (const id of [first, second]) f.automation.setPreset(id, 'unsafe')
  await f.take('build')
  const refused = await f.run(['terminals', 'take', f.terminalId('build')], 'docs-pane')
  assert.equal(refused.code, 1)
  assert.match(refused.stderr, /taken over by "first"/u)
  const typed = await f.run(
    ['terminals', 'send', '--session', second, f.terminalId('build'), 'x'],
    null,
  )
  assert.match(typed.stderr, /taken over by "first"/u)
  // Reading is unaffected.
  assert.equal((await f.read('build', 'docs-pane')).code, 0)

  // 收回: a person keeps it. The takeover ends; nobody may take it again until they stop.
  f.automation.setExclusive(target(f, 'build'), true)
  assert.equal(f.automation.locked(f.terminalId('build')), false)
  assert.deepEqual(f.automation.windowState(f.terminalId('build')), {
    type: 'automation',
    takeover: null,
    exclusive: true,
  })
  for (const pane of ['origin-pane', 'docs-pane']) {
    const again = await f.run(['terminals', 'take', f.terminalId('build')], pane)
    assert.equal(again.code, 1)
    assert.match(
      again.stderr,
      /end Human only or restore the maximized or picture-in-picture card/u,
    )
  }
  assert.deepEqual(f.store.snapshot().automation.prompts, [], 'a kept window is never asked about')
  f.automation.setExclusive(target(f, 'build'), false)
  await f.take('build', 'docs-pane')
})

test('a maximized or picture-in-picture terminal refuses a takeover and is listed as exclusive', async (t) => {
  const f = await automationFixture(t)
  await f.start({ preset: 'unsafe' })
  const id = f.terminalId('build')
  f.expanded.add(id)
  const refused = await f.run(['terminals', 'take', id])
  assert.equal(refused.code, 1)
  assert.match(
    refused.stderr,
    /end Human only or restore the maximized or picture-in-picture card/u,
  )
  assert.deepEqual(f.store.snapshot().automation.prompts, [])
  const listed = JSON.parse((await f.run(['terminals', 'ls'])).stdout).terminals
  assert.equal(listed.find((item: { id: string }) => item.id === id).exclusive, true)
  assert.equal(
    listed.find((item: { id: string }) => item.id === f.terminalId('docs')).exclusive,
    undefined,
  )
  f.expanded.delete(id)
  await f.take('build')
})

test('“only this time” allows one of the requests waiting on it; the rest ask again', async (t) => {
  const f = await automationFixture(t)
  const session = await f.start()
  const reads = [f.read('docs'), f.read('docs')]
  const [first] = await prompted(f)
  f.automation.answer(first!.id, 'once')
  const [again] = await prompted(f)
  assert.notEqual(again!.id, first!.id, 'the other request is asked about anew')
  f.automation.answer(again!.id, 'deny')
  const codes = (await Promise.all(reads)).map((result) => result.code).sort()
  assert.deepEqual(codes, [0, 1])
  assert.ok(f.store.automation.session(session))
})

test('a request whose CLI has gone takes no “only this time” from one still waiting', async (t) => {
  const f = await automationFixture(t)
  f.store.updateSettings({ automation: { promptSeconds: 5 } })
  await f.run(['start'])
  const stop = new AbortController()
  const gone = f.read('docs', 'origin-pane', {}, stop.signal)
  const [prompt] = await prompted(f)
  // A read lists the connection three times (its pane, its session's terminal, its target), then
  // joins the question at once.
  let lists = 0
  const { promise: joined, resolve: listed } = Promise.withResolvers<void>()
  f.slow.listing = () => {
    if (++lists === 3) listed()
  }
  const live = f.read('docs')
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

test('an interrupted start replaces nothing', async (t) => {
  const f = await automationFixture(t)
  const kept = await f.start()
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
  const starting = f.run(['start'], 'origin-pane', {}, stop.signal)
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

test('View suspends one-time and persistent takeovers, including explicit grants', async (t) => {
  const f = await automationFixture(t)
  const session = await f.start({ name: 'agent', preset: 'unsafe' })
  await f.take('build')
  f.automation.setPreset(session, 'view')
  assert.equal(f.automation.locked(f.terminalId('build')), false)
  assert.equal(f.marks.at(-1)?.label, 'released by agent, its rights changed')
  // View also ends a takeover a person allowed just once.
  f.automation.setPreset(session, 'assist')
  const taking = f.run(['terminals', 'take', f.terminalId('docs')])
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
  f.store.automation.setRule(session, 'notes.create', '', 'allow')
  assert.equal((await f.run(['terminals', 'take', f.terminalId('docs')])).code, 1)
  assert.equal((await f.run(['notes', 'create'])).code, 1)
  f.automation.setPreset(session, 'assist')
  await f.take('docs')
  // Who holds a window is said only to a session that may read it.
  const other = await f.start({ pane: 'build-pane' })
  const blind = await f.run(['terminals', 'send', f.terminalId('docs'), 'x'], 'build-pane')
  assert.match(blind.stderr, /another automation session has taken/u)
  f.automation.setPreset(other, 'view')
  const seeing = await f.run(['terminals', 'send', f.terminalId('docs'), 'x'], 'build-pane')
  assert.match(seeing.stderr, /taken over by "agent"/u)
})

test('per-terminal deny revokes takeovers and blocks take grants; per-terminal grant overrides global deny', async (t) => {
  const f = await automationFixture(t)
  const session = await f.start({ preset: 'unsafe' })
  const buildId = f.terminalId('build')
  const docsId = f.terminalId('docs')
  await f.take('build')
  f.store.automation.grant(session, target(f, 'build'), 'take')
  assert.equal(f.automation.locked(buildId), true)
  // Per-terminal terminals.read=deny revokes takeover and blocks take grant.
  assert.equal(
    f.automation.setRules(session, buildId, [{ operation: 'terminals.read', decision: 'deny' }]),
    true,
  )
  assert.equal(f.automation.locked(buildId), false)
  assert.equal((await f.run(['terminals', 'take', buildId])).code, 1)
  // Also revokes a one-time takeover.
  f.automation.setPreset(session, 'assist')
  const taking = f.run(['terminals', 'take', docsId])
  const [prompt] = await prompted(f)
  f.automation.answer(prompt!.id, 'once')
  assert.equal((await taking).code, 0)
  assert.equal(f.automation.locked(docsId), true)
  f.automation.setRules(session, docsId, [{ operation: 'terminals.read', decision: 'deny' }])
  assert.equal(f.automation.locked(docsId), false)
  // Global terminals.read=deny is overridden by a per-terminal read grant.
  f.automation.setRules(session, docsId, [{ operation: 'terminals.read', decision: null }])
  f.automation.setRules(session, '', [{ operation: 'terminals.read', decision: 'deny' }])
  assert.equal((await f.read('docs')).code, 1)
  f.store.automation.grant(session, target(f, 'docs'), 'read')
  assert.equal((await f.read('docs')).code, 0)
})

test('authorizeAsset guards destroyed sockets, cleans listeners, checks fresh cli settings, and keeps sessions alive', async (t) => {
  const f = await automationFixture(t)
  const session = await f.start()
  // Pre-destroyed socket returns false without prompting or running work.
  const dead = new PassThrough()
  dead.destroy()
  let ran = false
  const denied = await f.automation.authorizeAsset(
    f.connection,
    session,
    'assets.push',
    '',
    dead,
    async () => {
      ran = true
    },
  )
  assert.equal(denied, false)
  assert.equal(ran, false)
  assert.deepEqual(f.store.snapshot().automation.prompts, [])
  // Stale connection.cli is ignored in favor of current store settings.
  const staleConnection = { ...f.connection, cli: { automation: true } }
  f.setCli({ automation: false })
  const fresh = new PassThrough()
  const staleResult = await f.automation.authorizeAsset(
    staleConnection,
    session,
    'assets.push',
    '',
    fresh,
    async () => {
      ran = true
    },
  )
  assert.equal(staleResult, false)
  assert.equal(ran, false)
  // Re-enable automation and test keep-alive during prompt & work, plus close listener cleanup.
  f.setCli({ automation: true })
  const active = await f.start()
  f.store.updateSettings({ automation: { sessionIdleHours: 1 } })
  const socket = new PassThrough()
  const beforeClose = socket.listenerCount('close')
  const { promise: workGate, resolve: releaseWork } = Promise.withResolvers<void>()
  const { promise: inWork, resolve: enteredWork } = Promise.withResolvers<void>()
  const pending = f.automation.authorizeAsset(
    f.connection,
    active,
    'assets.push',
    '',
    socket,
    async () => {
      enteredWork()
      await workGate
    },
  )
  const [prompt] = await prompted(f)
  // Session stays alive across sweep() while prompting.
  f.store.db.prepare('UPDATE automation_sessions SET active_at=?').run(Date.now() - 7_200_000)
  f.automation.sweep()
  assert.ok(f.store.automation.session(active), 'not ended as idle while prompting')
  f.automation.answer(prompt!.id, 'once')
  await inWork
  // Session stays alive across sweep() while work runs.
  f.store.db.prepare('UPDATE automation_sessions SET active_at=?').run(Date.now() - 7_200_000)
  f.automation.sweep()
  assert.ok(f.store.automation.session(active), 'not ended as idle during transfer')
  releaseWork()
  assert.equal(await pending, true)
  assert.equal(socket.listenerCount('close'), beforeClose, 'close listener cleaned up')
  socket.destroy()
})

test('revoke and setRules deny immediately abort an in-progress asset push', async (t) => {
  const f = await automationFixture(t)
  await writeFile(join(f.work, 'payload.txt'), 'hello world')
  for (const mode of ['revoke', 'deny'] as const) {
    const session = await f.start({ preset: 'unsafe' })
    const receive = f.files.receive.bind(f.files)
    const { promise: hold, resolve: release } = Promise.withResolvers<void>()
    const { promise: entered, resolve: atReceive } = Promise.withResolvers<void>()
    f.files.receive = async (...args) => {
      atReceive()
      await hold
      return receive(...args)
    }
    const pushing = f.canvas(['assets', 'push', '--session', session, 'payload.txt'])
    await entered
    if (mode === 'revoke') f.automation.revoke(session)
    else f.automation.setRules(session, '', [{ operation: 'assets.push', decision: 'deny' }])
    release()
    const result = await pushing
    f.files.receive = receive
    assert.equal(result.code, 1, `push aborted on ${mode}`)
    assert.equal(f.store.assets.views().length, 0, `no asset written after ${mode}`)
  }
})
