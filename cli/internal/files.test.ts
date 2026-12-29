import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Writable } from 'node:stream'
import { test } from 'node:test'
import { readFileTo } from './files.ts'

test('readFileTo destroys the output stream on mid-body write error instead of leaving it open', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'canvas-files-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const path = join(root, 'data.bin')
  await writeFile(path, Buffer.alloc(128 * 1024, 0x61))

  let writes = 0
  const chunks: Buffer[] = []
  const output = new Writable({
    write(chunk, _encoding, callback) {
      writes++
      chunks.push(Buffer.from(chunk))
      if (writes === 2) callback(new Error('broken pipe'))
      else callback()
    },
  })
  output.on('error', () => {})

  await assert.rejects(readFileTo(path, output), /broken pipe/)
  assert.equal(output.destroyed, true)
  const headerLine = chunks[0]!.toString('utf8')
  assert.deepEqual(JSON.parse(headerLine), { filename: 'data.bin', size: 128 * 1024 })
})

test('readFileTo does not destroy output when failing before header is written', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'canvas-files-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const output = new Writable({
    write(_chunk, _encoding, callback) {
      callback()
    },
  })
  await assert.rejects(readFileTo(join(root, 'missing.bin'), output), /File not found/)
  assert.equal(output.destroyed, false)
})
