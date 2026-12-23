import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store } from './state.ts'
import { createApp } from './app.ts'
import type { TerminalManager } from './terminals.ts'
import { defaultSettings } from '../shared/settings.ts'

test('global font defaults do not write data; generic chains persist and publish only real changes', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'canvas-settings-'))
  const file = join(directory, 'canvas.db')
  let store = new Store(file)
  t.after(() => {
    store.close()
    rmSync(directory, { recursive: true, force: true })
  })
  assert.deepEqual(store.settings(), defaultSettings())
  assert.equal(store.get('settings', 'global'), undefined)
  let changes = 0
  store.on('change', () => changes++)
  store.updateSettings(defaultSettings())
  assert.equal(changes, 0)
  assert.equal(store.get('settings', 'global'), undefined)
  // Every other setting at its default: these are the ones this test changes.
  const settings = {
    ...defaultSettings(),
    contentFont: {
      stack: [
        { family: 'Future Bundled Font Compact' },
        { family: '本机字体' },
        { family: 'monospace' },
      ],
      ligatures: true,
    },
    terminalTheme: 'light' as const,
    terminalCell: { width: 8, height: 18 },
    assetVersionLimit: 0,
  }
  store.updateSettings(settings)
  assert.equal(changes, 1)
  assert.deepEqual(store.snapshot().settings, settings)
  store.updateSettings(settings)
  assert.equal(changes, 1)
  store.close()
  store = new Store(file)
  assert.deepEqual(store.settings(), settings)
  assert.equal(store.revision, 0)
})

test('a change to a group of settings names only its fields, so devices editing others never collide', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'canvas-settings-'))
  const store = new Store(join(directory, 'canvas.db'))
  t.after(() => {
    store.close()
    rmSync(directory, { recursive: true, force: true })
  })
  const defaults = defaultSettings()
  // Two devices, each changing one field of each group.
  store.updateSettings({
    recording: { maxSeconds: 600 },
    cli: { webPreview: false },
    automation: { logRows: 50 },
  })
  store.updateSettings({
    recording: { dashcamBytes: 2 * 1024 ** 2 },
    cli: { assets: 'connection' },
    automation: { promptSeconds: 30 },
  })
  const { recording, cli, automation } = store.settings()
  assert.deepEqual(recording, {
    ...defaults.recording,
    maxSeconds: 600,
    dashcamBytes: 2 * 1024 ** 2,
  })
  assert.deepEqual(cli, { ...defaults.cli, webPreview: false, assets: 'connection' })
  assert.deepEqual(automation, { ...defaults.automation, logRows: 50, promptSeconds: 30 })
  assert.throws(() => store.updateSettings({ recording: { maxSeconds: 1 } }))
})

test('settings routes enforce account/origin boundaries and validate family names independently of catalog', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'canvas-settings-api-'))
  const store = new Store(join(directory, 'canvas.db'))
  t.after(() => {
    store.close()
    rmSync(directory, { recursive: true, force: true })
  })
  store.access.addSession('fixture')
  const app = createApp(
    store,
    { username: 'fixture', passwordHash: 'unused' },
    {} as TerminalManager,
  )
  const call = (body?: unknown, token = 'fixture', origin = 'http://localhost') =>
    app.request('http://localhost/api/settings', {
      method: body ? 'PATCH' : 'GET',
      headers: {
        Host: 'localhost',
        Origin: origin,
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    })
  assert.equal((await call(undefined, 'missing')).status, 401)
  assert.equal((await call(defaultSettings(), 'fixture', 'https://elsewhere.test')).status, 403)
  const good = {
    contentFont: {
      stack: [
        { family: '  New Font  ' },
        { family: 'new font' },
        { family: 'Maple Mono NF CN' },
        { family: 'Maple Mono Normal NF CN' },
        { family: 'monospace' },
      ],
      ligatures: true,
    },
    terminalCell: { width: 8, height: 18 },
    assetVersionLimit: 0,
  }
  assert.equal((await call(good)).status, 200)
  assert.deepEqual((await (await call()).json()).contentFont.stack, [
    { family: 'New Font' },
    { family: 'Maple Mono NF CN' },
    { family: 'Maple Mono Normal NF CN' },
    { family: 'monospace' },
  ])
  for (const contentFont of [
    { stack: [], ligatures: false },
    { stack: [{ family: 'font; color:red' }], ligatures: false },
    { stack: [{ family: 'url(https://font.test)' }], ligatures: false },
    { stack: [{ family: 'font\nface' }], ligatures: false },
    { stack: [{ family: 'monospace', unknown: true }], ligatures: false },
    { stack: [{ family: 'monospace' }], ligatures: 'false' },
    { ...defaultSettings().contentFont, unknown: true },
  ])
    assert.equal((await call({ contentFont, terminalCell: good.terminalCell })).status, 400)
  // A patch names only what it changes: leaving terminalCell out keeps it.
  assert.equal((await call({ contentFont: good.contentFont })).status, 200)
  assert.deepEqual(store.settings().terminalCell, good.terminalCell)
  for (const assetVersionLimit of [-1, 1.5, 1001, '3', null])
    assert.equal((await call({ assetVersionLimit })).status, 400)
  const before = store.settings()
  assert.equal((await call({ assetVersionLimit: 3 })).status, 200)
  assert.deepEqual(store.settings(), { ...before, assetVersionLimit: 3 }, 'other settings are kept')
  for (const terminalCell of [
    {},
    { width: 0, height: 16 },
    { width: -1, height: 16 },
    { width: 7.25, height: 129 },
    { width: '7.25', height: 16 },
    { width: 7.25, height: 16, browser: 'local' },
  ]) {
    assert.equal((await call({ contentFont: good.contentFont, terminalCell })).status, 400)
    assert.deepEqual(store.settings().terminalCell, good.terminalCell)
  }
})

test('invalid stored settings fail explicitly without overwriting their document or substituting defaults', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'canvas-settings-invalid-'))
  const store = new Store(join(directory, 'canvas.db'))
  t.after(() => {
    store.close()
    rmSync(directory, { recursive: true, force: true })
  })
  let changes = 0
  store.on('change', () => changes++)
  for (const invalid of [
    null,
    {},
    { contentFont: { stack: [], ligatures: false } },
    { contentFont: { stack: [{ family: 'monospace', unknown: true }], ligatures: true } },
  ]) {
    const raw = JSON.stringify(invalid)
    store.db
      .prepare(
        "INSERT INTO documents(kind,id,body) VALUES('settings','global',?) ON CONFLICT(kind,id) DO UPDATE SET body=excluded.body",
      )
      .run(raw)
    assert.throws(() => store.settings())
    assert.throws(() => store.snapshot())
    assert.equal(
      store.db.prepare("SELECT body FROM documents WHERE kind='settings' AND id='global'").get()!
        .body,
      raw,
    )
  }
  assert.equal(changes, 0)
  assert.equal(store.revision, 0)
})
