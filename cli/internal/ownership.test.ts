import assert from 'node:assert/strict'
import type { Stats } from 'node:fs'
import test from 'node:test'
import { owned, sealed } from './ownership.ts'

const entry = (uid: number, mode: number) => ({ uid, mode }) as Stats

test('on POSIX only the account itself owns a path', () => {
  const uid = process.getuid?.() ?? 1000
  assert.equal(owned(entry(uid, 0o100600), 'linux'), true)
  assert.equal(owned(entry(uid + 1, 0o100600), 'linux'), false)
})

test('on Windows the profile ACL decides, not an owner or mode bit Node does not report', () => {
  assert.equal(owned(entry(0, 0o666), 'win32'), true)
  assert.equal(sealed(entry(0, 0o666), 0o077, 'win32'), true)
})

test('sealed refuses what another account can write on POSIX', () => {
  assert.equal(sealed(entry(1, 0o100600), 0o077, 'linux'), true)
  assert.equal(sealed(entry(1, 0o100640), 0o077, 'linux'), false)
  assert.equal(sealed(entry(1, 0o100644), 0o002, 'linux'), true)
  assert.equal(sealed(entry(1, 0o100646), 0o002, 'linux'), false)
})
