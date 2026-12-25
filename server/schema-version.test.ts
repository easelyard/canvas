import assert from 'node:assert/strict'
import { copyFileSync, existsSync, mkdtempDisposableSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { CanvasError } from '../cli/errors.ts'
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

test('refusing an unversioned or future database leaves its database and WAL untouched', () => {
  using directory = mkdtempDisposableSync(join(tmpdir(), 'canvas-schema-'))
  for (const version of [0, 9999]) {
    const source = join(directory.path, `v${version}-source.db`)
    const path = join(directory.path, `v${version}.db`)
    {
      using db = new DatabaseSync(source)
      db.exec(
        `PRAGMA journal_mode=WAL; CREATE TABLE existing (id INTEGER); PRAGMA user_version = ${version}; INSERT INTO existing VALUES (1)`,
      )
      // Copy before closing, so the schema and write stay in the WAL, as after an unclean stop.
      copyFileSync(source, path)
      copyFileSync(`${source}-wal`, `${path}-wal`)
    }
    const database = readFileSync(path),
      wal = readFileSync(`${path}-wal`)
    assert.ok(wal.length > 0, 'the fixture has an uncheckpointed WAL')
    assert.throws(
      () => new Store(path),
      (error: unknown) =>
        error instanceof CanvasError &&
        error.message ===
          (version === 0
            ? `${path} was made by Canvas 0.x, which 1.0 cannot open. Nothing was changed. 0.x data needs a separate conversion; to try 1.0, set CANVAS_DATA_DIR to a new directory.`
            : `${path} uses Canvas database schema ${version}, newer than this 1.0 server supports. Nothing was changed. Use a newer Canvas, or set CANVAS_DATA_DIR to another directory.`),
    )
    assert.deepEqual(readFileSync(path), database)
    assert.deepEqual(readFileSync(`${path}-wal`), wal)
    assert.ok(existsSync(`${path}-wal`), 'the WAL is neither checkpointed nor removed')
  }
})
