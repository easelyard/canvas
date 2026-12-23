import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { connectFixture } from './test-connect.ts'
import { createTestConnection, createTestRuntime } from './test-runtime.ts'

type Fixture = Awaited<ReturnType<typeof connectFixture>>

/** Runs a command that must be refused, naming the setting that refuses it. */
async function refused(f: Fixture, args: string[], setting: string) {
  const { code, stderr } = await f.canvas(args)
  assert.equal(code, 1, args.join(' '))
  assert.ok(stderr.endsWith(`(Canvas: Edit connection › CLI › ${setting})\n`), stderr)
}

test('file preview decides canvas open of files, folders and links; a connection overrides the default', async (t) => {
  const f = await connectFixture(t)
  await writeFile(join(f.work, 'notes.md'), '# Notes')
  await mkdir(join(f.work, 'site'))
  f.store.updateSettings({ cli: { filePreview: false } })
  for (const target of ['notes.md', 'site', 'https://example.test/'])
    await refused(f, ['open', target], 'File preview')
  f.setCli({ filePreview: true })
  // Allowed, it goes on to the browser, of which this fixture has none.
  const allowed = await f.canvas(['open', 'notes.md'])
  assert.match(allowed.stderr, /no Canvas browser is showing this terminal/u)
})

test('web preview decides canvas preview, capture and open --preview', async (t) => {
  const f = await connectFixture(t)
  await mkdir(join(f.work, 'site'))
  await writeFile(join(f.work, 'site/index.html'), '<h1>Site</h1>')
  f.setCli({ webPreview: false })
  for (const args of [
    ['preview', 'site'],
    ['open', '--preview', 'site/index.html'],
    ['capture', '--', process.execPath, '-e', 'setTimeout(() => {}, 60000)'],
  ])
    await refused(f, args, 'Web preview')
})

test('the Assets scope: none refuses even a push, a connection reaches only its own', async (t) => {
  const f = await connectFixture(t)
  const other = createTestConnection(f.store, { name: 'Beta' })
  const otherRuntime = createTestRuntime(f.store, other, { runtime: 'hc' })
  const theirs = await f.addAsset('theirs', { runtimeId: otherRuntime.id })
  const unassociated = await f.addAsset('loose')
  await writeFile(join(f.work, 'a.txt'), 'a')

  f.setCli({ assets: 'none' })
  for (const args of [
    ['push', 'a.txt'],
    ['ls', '--all'],
    ['show', theirs.id],
  ])
    await refused(f, ['assets', ...args], 'Assets')

  f.setCli({ assets: 'connection' })
  const pushed = await f.canvas(['assets', 'push', 'a.txt'])
  assert.equal(pushed.code, 0, pushed.stderr)
  const own = pushed.stdout.trim()
  const listed = await f.canvas(['assets', 'ls', '--all'], null)
  assert.equal(listed.code, 0, listed.stderr)
  assert.ok(listed.stdout.includes(own))
  assert.ok(!listed.stdout.includes(theirs.id), 'another connection’s Asset is out of reach')
  assert.ok(!listed.stdout.includes(unassociated.id), 'so is an Asset of no connection')
  for (const args of [
    ['show', theirs.id],
    ['pull', unassociated.id],
    ['push', '--to', theirs.id, 'a.txt'],
  ])
    await refused(f, ['assets', ...args], 'Assets')

  f.setCli({})
  const all = await f.canvas(['assets', 'ls', '--all'])
  for (const id of [own, theirs.id, unassociated.id]) assert.ok(all.stdout.includes(id))

  // Tightened while a push is under way, the setting holds for the write.
  const receive = f.files.receive.bind(f.files)
  f.files.receive = (...args) => {
    f.setCli({ assets: 'connection' })
    return receive(...args)
  }
  await refused(f, ['assets', 'push', '--to', theirs.id, 'a.txt'], 'Assets')
  assert.equal(f.store.assets.get(theirs.id)!.files.length, 1, 'nothing was written to it')
})

test('automation off for a connection refuses every automation command from it', async (t) => {
  const f = await connectFixture(t)
  f.store.updateSettings({ cli: { automation: false } })
  await refused(f, ['automation', 'start'], 'Automation')
  assert.deepEqual(f.store.automation.sessions(), [])
})
