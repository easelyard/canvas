import assert from 'node:assert/strict'
import { mkdtempDisposableSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { Store } from './state.ts'

test('a fresh database starts versioned and can be reopened without losing settings', () => {
  using directory = mkdtempDisposableSync(join(tmpdir(), 'canvas-schema-'))
  const path = join(directory.path, 'canvas.db')
  const first = new Store(path)
  try {
    assert.equal(first.db.prepare('PRAGMA user_version').get()?.user_version, 1)
    first.updateSettings({ devices: { historyHours: 10 } })
  } finally {
    first.close()
  }
  const reopened = new Store(path)
  try {
    assert.equal(reopened.settings().devices.historyHours, 10)
  } finally {
    reopened.close()
  }
})

test('opening an unversioned or future database leaves it untouched', () => {
  using directory = mkdtempDisposableSync(join(tmpdir(), 'canvas-schema-'))
  for (const version of [0, 9999]) {
    const path = join(directory.path, `v${version}.db`)
    {
      using db = new DatabaseSync(path)
      db.exec(`CREATE TABLE existing (id INTEGER); PRAGMA user_version = ${version}`)
    }
    const before = readFileSync(path)
    assert.throws(() => new Store(path), /schema|version|database/i)
    assert.deepEqual(readFileSync(path), before)
  }
})
