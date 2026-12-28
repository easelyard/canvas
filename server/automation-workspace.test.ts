import { test } from 'node:test'
import assert from 'node:assert/strict'
import { automationFixture, prompted, target } from './test-automation.ts'

test('workspace: explicit management covers only the new canvas, and undo preserves later human moves', async (t) => {
  const f = await automationFixture(t)
  const start = await f.start()
  const invoke = async (...args: string[]) => {
    const result = await f.run(args)
    assert.equal(result.code, 0, result.stderr)
    return JSON.parse(result.stdout)
  }
  const creating = invoke('canvases', 'create', '--name', 'Review', '--manage')
  const [prompt] = await prompted(f)
  assert.equal(prompt!.operation, 'canvases.manage')
  f.automation.answer(prompt!.id, 'once')
  const { id } = await creating
  const refused = await f.run(['notes', 'create', '--canvas', id, '--manage'])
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
  f.store.canvases.applyLayout(id, [{ id: b, x: 300 }])
  assert.equal((await f.run(['canvases', 'layout', id, '--cards', nodes])).code, 1)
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
  f.store.access.addSession('browser')
  const removal = f.store.canvases.removeCard(id, a, 'browser')!
  f.store.canvases.restoreCard(id, removal.undo!.token, 'browser')
  const { canvas: restored } = await invoke('canvases', 'show', id)
  assert.equal(restored.cards.find((card: { id: string }) => card.id === a).changed, true)
  await invoke('canvases', 'release', id)
  await invoke('canvases', 'release', id)
  assert.deepEqual(f.automation.stopEdit({ kind: 'canvas', id, sessionId: start, undo: true }), {
    restored: 0,
    skipped: 1,
  })
})

test('workspace: undo counts a held terminal resize as skipped and leaves its size', async (t) => {
  const f = await automationFixture(t)
  const session = await f.start({ preset: 'unsafe' })
  const { id } = f.store.canvases.save({ name: 'Review', nodes: [] })
  const card = f.terminalId('build')
  f.store.canvases.save({
    ...f.store.canvases.get(id)!,
    nodes: [{ id: card, type: 'terminal', ...f.store.canvases.windowSize(card), x: 0, y: 0 }],
  })
  await f.run(['canvases', 'take', id])
  const before = f.store.canvases.windowSize(card)
  const resized = await f.run([
    'canvases',
    'layout',
    id,
    '--cards',
    JSON.stringify([{ id: card, width: before.width + 40 }]),
  ])
  assert.equal(resized.code, 0, resized.stderr)
  assert.equal(f.store.canvases.windowSize(card).width, before.width + 40)
  await f.take('build')
  assert.deepEqual(f.automation.stopEdit({ kind: 'canvas', id, sessionId: session, undo: true }), {
    restored: 0,
    skipped: 1,
  })
  assert.equal(f.store.canvases.windowSize(card).width, before.width + 40)
})

test('workspace: resizing a held terminal is refused before a person is asked', async (t) => {
  const f = await automationFixture(t)
  const session = await f.start({ preset: 'unsafe' })
  const { id } = f.store.canvases.save({ name: 'Review', nodes: [] })
  const card = f.terminalId('build')
  f.store.canvases.save({
    ...f.store.canvases.get(id)!,
    nodes: [{ id: card, type: 'terminal', ...f.store.canvases.windowSize(card), x: 0, y: 0 }],
  })
  await f.run(['canvases', 'take', id])
  await f.take('build')
  f.store.automation.setRule(session, 'terminals.resize', card, 'ask')
  const before = f.store.canvases.windowSize(card)
  const refused = await f.run([
    'canvases',
    'layout',
    id,
    '--cards',
    JSON.stringify([{ id: card, width: before.width + 40 }]),
  ])
  assert.equal(refused.code, 1)
  assert.match(refused.stderr, /under automation control cannot be resized/u)
  assert.deepEqual(f.store.snapshot().automation.prompts, [])
  assert.equal(f.store.canvases.windowSize(card).width, before.width)
})

test('workspace: undoing an edit of a deleted canvas restores nothing and forgets the edit', async (t) => {
  const f = await automationFixture(t)
  const sessionId = await f.start({ preset: 'unsafe' })
  const { id } = f.store.canvases.save({ name: 'Review', nodes: [] })
  for (const args of [['take'], ['add', f.terminalId('docs')], ['rename', '--name', 'Renamed']])
    assert.equal((await f.run(['canvases', args[0]!, id, ...args.slice(1)])).code, 0)
  f.store.canvases.remove(id)
  assert.deepEqual(f.automation.stopEdit({ kind: 'canvas', id, sessionId, undo: true }), {
    restored: 0,
    skipped: 2,
  })
  assert.equal(f.store.automation.summary().edits, undefined)
})

test('workspace: managing a new note grants only that note and records its own name', async (t) => {
  const f = await automationFixture(t)
  const run = (...args: string[]) => f.run(args)
  const session = await f.start({ preset: 'auto' })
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
  f.store.automation.setRule(session, 'notes.undo', id, 'ask')
  const undo = run('notes', 'undo', id)
  const [prompt] = await prompted(f)
  assert.equal((await run('notes', 'append', id, '--text', 'Next')).code, 0)
  f.automation.answer(prompt!.id, 'once')
  assert.match((await undo).stderr, /no change is available/)
  assert.ok(f.store.canvases.note(id)?.content.endsWith('Next'))
  f.store.automation.setRule(session, 'notes.check', id, 'ask')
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

test('workspace: unheld note writes by one session are one undo stretch', async (t) => {
  const f = await automationFixture(t)
  await f.start({ preset: 'unsafe' })
  const note = f.store.canvases.saveNote({ title: 'Log', content: 'start' })
  for (const text of ['one', 'two'])
    assert.equal((await f.run(['notes', 'append', note.id, '--text', text])).code, 0)
  const edit = f.store.snapshot().automation.edits!.find((item) => item.id === note.id)!
  assert(edit.remainingMs! > 0 && edit.remainingMs! <= 30_000)
  const undone = await f.run(['notes', 'undo', note.id])
  assert.equal(undone.code, 0, undone.stderr)
  assert.equal(f.store.canvases.note(note.id)!.content, 'start')
})

test('workspace: a person’s edit between agent writes starts a new undo stretch', async (t) => {
  const f = await automationFixture(t)
  await f.start({ preset: 'unsafe' })
  const note = f.store.canvases.saveNote({ title: 'Log', content: 'start' })
  assert.equal((await f.run(['notes', 'append', note.id, '--text', 'one'])).code, 0)
  const current = f.store.canvases.note(note.id)!
  f.store.canvases.saveNote({ ...current, content: current.content + ' by person' })
  assert.equal((await f.run(['notes', 'append', note.id, '--text', 'two'])).code, 0)
  assert.equal((await f.run(['notes', 'undo', note.id])).code, 0)
  assert.equal(f.store.canvases.note(note.id)!.content, 'start\none by person')
})

test('workspace: undo never reverts a person’s later note edit', async (t) => {
  const f = await automationFixture(t)
  await f.start({ preset: 'unsafe' })
  const note = f.store.canvases.saveNote({ title: 'Log', content: 'start' })
  assert.equal((await f.run(['notes', 'append', note.id, '--text', 'one'])).code, 0)
  const current = f.store.canvases.note(note.id)!
  f.store.canvases.saveNote({ ...current, content: current.content + ' by person' })
  const undone = await f.run(['notes', 'undo', note.id])
  assert.equal(undone.code, 0, undone.stderr)
  assert.deepEqual(JSON.parse(undone.stdout), { restored: 0, skipped: 1 })
  assert.equal(f.store.canvases.note(note.id)!.content, 'start\none by person')
})

test('workspace: undo ends after 30 seconds and a later edit starts a new stretch', async (t) => {
  const f = await automationFixture(t)
  await f.start({ preset: 'unsafe' })
  const note = f.store.canvases.saveNote({ title: 'Log', content: 'start' })
  assert.equal((await f.run(['notes', 'append', note.id, '--text', 'one'])).code, 0)
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  t.mock.timers.tick(30_001)
  assert.equal(f.store.snapshot().automation.edits, undefined)
  const expired = await f.run(['notes', 'undo', note.id])
  assert.equal(expired.code, 1)
  assert.match(expired.stderr, /no change is available/)
  assert.equal(f.store.canvases.note(note.id)!.content, 'start\none')
  assert.equal((await f.run(['notes', 'append', note.id, '--text', 'two'])).code, 0)
  assert.equal((await f.run(['notes', 'undo', note.id])).code, 0)
  assert.equal(f.store.canvases.note(note.id)!.content, 'start\none')
})

test('workspace: new agent edits and releases restart the undo deadline', async (t) => {
  const f = await automationFixture(t)
  await f.start({ preset: 'unsafe' })
  const note = f.store.canvases.saveNote({ title: 'Log', content: 'start' })
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  assert.equal((await f.run(['notes', 'append', note.id, '--text', 'one'])).code, 0)
  const first = f.store.snapshot().automation.edits![0]!
  t.mock.timers.tick(20_000)
  assert.equal((await f.run(['notes', 'append', note.id, '--text', 'two'])).code, 0)
  const second = f.store.snapshot().automation.edits![0]!
  assert(second.changedAt! > first.changedAt!)
  assert(second.remainingMs! > 29_000)
  t.mock.timers.tick(20_000)
  assert(f.store.snapshot().automation.edits)
  t.mock.timers.tick(10_001)
  assert.equal(f.store.snapshot().automation.edits, undefined)
  assert.equal((await f.run(['notes', 'take', note.id])).code, 0)
  assert.equal((await f.run(['notes', 'append', note.id, '--text', 'three'])).code, 0)
  t.mock.timers.tick(45_000)
  assert.equal(f.store.snapshot().automation.edits![0]!.active, true)
  assert.equal((await f.run(['notes', 'release', note.id])).code, 0)
  const released = f.store.snapshot().automation.edits![0]!
  assert.equal(released.active, false)
  assert(released.remainingMs! > 29_000)
  t.mock.timers.tick(29_000)
  assert(f.store.snapshot().automation.edits)
  t.mock.timers.tick(2_000)
  assert.equal(f.store.snapshot().automation.edits, undefined)
})

test('workspace: keeping a finished edit ends its undo everywhere', async (t) => {
  const f = await automationFixture(t)
  const sessionId = await f.start({ preset: 'unsafe' })
  const note = f.store.canvases.saveNote({ title: 'Log', content: 'start' })
  assert.equal((await f.run(['notes', 'append', note.id, '--text', 'one'])).code, 0)
  assert.deepEqual(f.automation.stopEdit({ kind: 'note', id: note.id, sessionId, undo: false }), {
    restored: 0,
    skipped: 0,
  })
  assert.equal(f.store.snapshot().automation.edits, undefined)
  assert.equal((await f.run(['notes', 'undo', note.id])).code, 1)
  assert.equal(f.store.canvases.note(note.id)!.content, 'start\none')
})

test('workspace: a note edit too long to save leaves the change before it to be undone', async (t) => {
  const f = await automationFixture(t)
  const note = f.store.canvases.saveNote({ title: 'Log', content: 'a'.repeat(199_990) })
  const session = await f.start({ name: 'first', preset: 'unsafe' })
  assert.equal((await f.run(['notes', 'append', note.id, '--text', 'one'])).code, 0)
  const later = await f.start({ name: 'second', preset: 'unsafe', pane: 'build-pane' })
  const refused = await f.run(['notes', 'append', note.id, '--text', 'far too much'], 'build-pane')
  assert.equal(refused.code, 1)
  assert.deepEqual(
    f.store.snapshot().automation.edits!.map(({ id, sessionId, undo }) => [id, sessionId, undo]),
    [[note.id, session, true]],
  )
  assert.equal((await f.run(['notes', 'undo', note.id])).code, 0)
  assert.equal(f.store.canvases.note(note.id)!.content, note.content)
  // Once saved, a later session's change is the one there is to undo.
  assert.equal((await f.run(['notes', 'append', note.id, '--text', 'two'], 'build-pane')).code, 0)
  assert.equal(f.store.snapshot().automation.edits![0]!.sessionId, later)
})

test('workspace: drafts append a private section and note rewrites need takeover even in Unsafe', async (t) => {
  const f = await automationFixture(t)
  const session = await f.start({ preset: 'unsafe' })
  const terminal = f.terminalId('build')
  f.store.contents.updateComposer(target(f, 'build'), 'private')
  const show = ['composer', 'show', terminal]
  const edit = ['composer', 'append', terminal, '--text', 'draft']
  assert.equal((await f.run(edit)).code, 1)
  f.automation.setPreset(session, 'view')
  assert.equal((await f.run(show)).code, 1)
  f.automation.setPreset(session, 'auto')
  assert.equal(JSON.parse((await f.run(show)).stdout).content, 'private')
  f.automation.setPreset(session, 'unsafe')
  assert.equal((await f.run(['terminals', 'take', terminal])).code, 0)
  f.store.automation.setRule(session, 'composer', terminal, 'deny')
  assert.equal((await f.run(show)).code, 1)
  assert.equal((await f.run(edit)).code, 1)
  f.store.automation.setRule(session, 'composer', terminal, null)
  const append = await f.run(edit)
  assert.equal(append.code, 0, append.stderr)
  assert.doesNotMatch(append.stdout, /private/u)
  assert.equal(
    f.store.contents.composer(target(f, 'build'))?.content,
    'private\n\uFFFC---\uFFFC\ndraft',
  )
  const seen = JSON.parse((await f.run(show)).stdout)
  assert.equal(seen.content, f.store.contents.composer(target(f, 'build'))?.content)
  f.store.contents.updateComposer(target(f, 'build'), '')
  f.store.contents.updateComposer(target(f, 'build'), 'new')
  const current = f.store.contents.updateComposer(target(f, 'build'), 'newer')
  assert.equal(seen.version, current.version)
  const stale = await f.run([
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
  assert.equal(f.store.contents.composer(target(f, 'build'))?.content, 'newer')
  assert.equal((await f.run(['terminals', 'take', f.terminalId('origin')])).code, 1)
  assert(await f.automation.setGrant(session, target(f, 'build'), 'deny'))
  assert.equal((await f.run(['recording', 'status', terminal])).code, 1)
  assert(await f.automation.setGrant(session, target(f, 'build'), null))
  assert.equal((await f.run(['recording', 'status', terminal])).code, 0)
  const creating = await f.run(['notes', 'create', '--text=- [ ] test'])
  assert.equal(creating.code, 0, creating.stderr)
  const { id, version } = JSON.parse(creating.stdout)
  const rewrite = ['notes', 'edit', id, '--text', 'done', '--version', version]
  assert.equal((await f.run(rewrite)).code, 1)
  const check = await f.run([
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
  assert.equal((await f.run(['notes', 'take', id])).code, 0)
  assert.equal((await f.run(rewrite)).code, 1)
  rewrite[rewrite.length - 1] = JSON.parse(check.stdout).version
  assert.equal((await f.run(rewrite)).code, 0)
  assert.equal((await f.run(['notes', 'undo', id])).code, 0)
  assert.equal(JSON.parse((await f.run(['notes', 'read', id])).stdout).content, '- [x] test')
})

test('workspace: a device history approval does not grant live views or survive revocation', async (t) => {
  const f = await automationFixture(t)
  const run = (...args: string[]) => f.run(args)
  const session = await f.start()
  const id = f.store.access.addSession('browser')
  using page = f.store.presence.open('browser', () => {})
  const canvas = { id: 'overview', name: 'Overview' }
  const note = { kind: 'note', id: 'cvn_111111111111', name: 'Private' } as const
  const visit = (card?: typeof note) =>
    f.store.presence.update('browser', {
      pageKey: page.pageKey,
      profile: { name: 'Desk', color: '#111111', avatar: 'data:image/png;base64,AAAA' },
      view: { canvas, card, width: 600, height: 400 },
      interaction: true,
    })
  visit()
  visit(note)
  f.store.automation.setRule(session, 'presence', '', 'deny')
  const show = run('devices', 'show', id)
  const [prompt] = await prompted(f)
  assert.equal(prompt!.operation, 'devices.history')
  assert.equal(prompt!.scope, '')
  f.automation.answer(prompt!.id, 'session')
  const detail = JSON.parse((await show).stdout).device
  assert.deepEqual(detail.recent[0].card, note)
  assert.equal(detail.views, undefined)
  f.store.automation.setRule(session, 'notes.read', note.id, 'deny')
  const restricted = [{ restricted: true }]
  assert.deepEqual(JSON.parse((await run('devices', 'show', id)).stdout).device.recent, restricted)
  const history = async (...args: string[]) =>
    JSON.parse((await run('devices', 'history', id, ...args)).stdout)
  const first = await history('--limit', '1')
  assert.deepEqual(first.items, restricted)
  assert.deepEqual((await history('--before', String(first.next))).items[0].canvas, canvas)
  f.store.updateSettings({ devices: { historyHours: 0 } })
  assert.deepEqual(await history(), { historyEnabled: false, items: [] })
  f.store.automation.setRule(session, 'devices.history', '', 'deny')
  assert.equal((await run('devices', 'history', id)).code, 1)
  f.store.automation.setRule(session, 'presence', '', 'allow')
  const live = JSON.parse((await run('presence')).stdout).devices[0]
  assert.deepEqual(live.views, restricted)
  assert.equal(live.recent, undefined)
})
