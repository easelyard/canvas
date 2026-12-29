import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store } from './state.ts'

test('a nested transaction rolls back alone, and is undone with the outer one', (t) => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const add = (id: string) => store.db.prepare('INSERT INTO blobs VALUES(?,0,0)').run(id)
  {
    using outer = store.begin()
    add('outer')
    {
      using _inner = store.begin()
      add('abandoned')
    }
    {
      using inner = store.begin()
      add('inner')
      inner.commit()
    }
    outer.commit()
  }
  assert.deepEqual(
    [store.contents.hasBlob('outer'), store.contents.hasBlob('abandoned')],
    [true, false],
  )
  assert.equal(store.contents.hasBlob('inner'), true)
  {
    using _outer = store.begin()
    using inner = store.begin()
    add('undone')
    inner.commit()
  }
  assert.equal(store.contents.hasBlob('undone'), false)
  assert.equal(store.db.isTransaction, false)
})

test('the database file and its WAL are private to the user', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'canvas-state-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'canvas.db')
  const store = new Store(path)
  store.list('canvas')
  const mode = (file: string) => statSync(file).mode & 0o777
  assert.equal(mode(path), 0o600)
  for (const suffix of ['-wal', '-shm']) {
    if (existsSync(path + suffix)) assert.equal(mode(path + suffix), 0o600)
  }
  store.close()
  chmodSync(path, 0o644)
  const reopened = new Store(path)
  assert.equal(mode(path), 0o600)
  reopened.close()
})

test('a fresh database records schema version 1, reopens cleanly, and refuses newer schemas', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'canvas-state-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'canvas.db')
  const first = new Store(path)
  assert.equal(first.db.prepare('PRAGMA user_version').get()?.user_version, 1)
  first.updateSettings({ devices: { historyHours: 10 } })
  first.close()
  const reopened = new Store(path)
  assert.equal(reopened.settings().devices.historyHours, 10)
  reopened.db.exec('PRAGMA user_version = 9999')
  reopened.close()
  assert.throws(() => new Store(path), /schema 9999/u)
})

test('a second store on the same database refuses to start', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'canvas-state-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = new Store(join(dir, 'canvas.db'))
  t.after(() => store.close())
  assert.throws(() => new Store(join(dir, 'canvas.db')), /Canvas is already running/u)
})

test('Store.begin guards commit and dispose on closed or already-settled transactions', () => {
  const store = new Store(':memory:')
  {
    using tx = store.begin()
    store.db.prepare('INSERT INTO blobs VALUES(?,0,0)').run('once')
    tx.commit()
    // Re-entrant / duplicate commit is a safe no-op.
    tx.commit()
  }
  assert.equal(store.contents.hasBlob('once'), true)

  // Closing the store while a transaction is active must not throw on commit or dispose.
  {
    using tx = store.begin()
    store.close()
    tx.commit()
  }
  assert.throws(() => store.begin(), /Store is closed/u)
})
