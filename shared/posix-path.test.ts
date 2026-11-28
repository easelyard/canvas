import { test } from 'node:test'
import assert from 'node:assert/strict'
import { posix } from 'node:path'
import { normalizePath, pathExtension, resolvePath } from './posix-path.ts'

const paths = [
  '/',
  '//',
  '/a',
  '/a/',
  '/a//b',
  '/a/./b',
  '/a/../b',
  '/../a',
  '/a/b/../../..',
  '/a/b/c/../',
  'a/b',
  'a/../..',
  './a',
  '../a/b',
  '.',
  '/tmp/x y/中文 file.txt',
]

test('normalizing matches path.posix', () => {
  for (const path of paths) assert.equal(normalizePath(path), posix.normalize(path), path)
})

test('resolving against an absolute directory matches path.posix', () => {
  for (const base of ['/', '/srv/work', '/srv/work/', '/a/b/..'])
    for (const relative of ['x', './x', '../x', '../../../../x', 'a/b/', '/abs/x', '.', '..'])
      assert.equal(
        resolvePath(base, relative),
        posix.resolve(base, relative),
        `${base} + ${relative}`,
      )
})

test('extensions match path.posix', () => {
  for (const path of [
    'a.txt',
    'a.tar.gz',
    '.bashrc',
    '..',
    '...',
    'name.',
    'dir.d/file',
    'v1.2.3',
    'app-1.4.0',
    '/x/y.md/',
    'noext',
    '',
  ])
    assert.equal(pathExtension(path), posix.extname(path), path)
})

test('extensions match path.posix where a name is mostly dots', () => {
  for (const path of ['...', '....x', '..x', 'a..', '.a.b', '..a.b', '.x', '.', 'x.', '.x.'])
    assert.equal(pathExtension(path), posix.extname(path), path)
})
