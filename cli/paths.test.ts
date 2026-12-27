import assert from 'node:assert/strict'
import { posix, win32 } from 'node:path'
import test from 'node:test'
import { within } from './paths.ts'

test('only the root and what lies below it are within a root', () => {
  assert.equal(within('/site', '/site', posix), '')
  assert.equal(within('/site', '/site/a/b.html', posix), 'a/b.html')
  assert.equal(within('/site', '/site/..notes', posix), '..notes')
  assert.equal(within('/site', '/', posix), undefined)
  assert.equal(within('/site', '/site-2/a', posix), undefined)
})

test('another Windows drive is outside', () => {
  assert.equal(within('C:\\site', 'c:\\site\\a.html', win32), 'a.html')
  assert.equal(within('C:\\site', 'D:\\private\\a.html', win32), undefined)
})
