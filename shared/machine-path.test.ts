import { test } from 'node:test'
import assert from 'node:assert/strict'
import { posix, win32 } from 'node:path'
import {
  fileUrlPath,
  isAbsolutePath,
  normalizePath,
  pathExtension,
  resolvePath,
} from './machine-path.ts'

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

test('a Windows drive path follows path.win32, written with forward slashes', () => {
  const written = (path: string) => path.replaceAll('\\', '/')
  for (const path of ['C:\\', 'c:/', 'C:\\a\\..\\..\\b', 'C:/a//b\\.\\c\\', 'D:\\工作\\x y.txt'])
    assert.equal(normalizePath(path), written(win32.normalize(path)), path)
  for (const base of ['C:\\', 'C:\\work\\app', 'C:/work/app/'])
    for (const relative of ['.', '..', 'a.txt', '.\\src\\a.ts', '../a.txt', 'src/a/', 'D:\\b.txt'])
      assert.equal(
        resolvePath(base, relative),
        written(win32.resolve(base, relative)),
        `${base} + ${relative}`,
      )
})

test('an absolute path starts at a root or a drive, without control characters', () => {
  for (const path of ['/', '/a b', 'C:\\a', 'c:/a']) assert(isAbsolutePath(path), path)
  for (const path of [
    undefined,
    '',
    'a',
    '~/a',
    'C:',
    'C:a',
    '\\\\host\\share',
    '/a\nb',
    '/' + 'a'.repeat(8192),
  ])
    assert(!isAbsolutePath(path), path)
})

test('a file URL names a path on either system', () => {
  assert.equal(fileUrlPath('/a%20b/%E4%B8%AD'), '/a b/中')
  assert.equal(fileUrlPath('/C:/a%20b'), 'C:/a b')
  assert.equal(fileUrlPath('/C:%5Ca'), 'C:\\a')
  for (const path of ['//host/share', '/bad%ZZ', '/a%0Ab', ''])
    assert.equal(fileUrlPath(path), undefined)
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
    '....x',
    'a..',
    '.a.b',
    '..a.b',
    '.',
    '.x.',
  ])
    assert.equal(pathExtension(path), posix.extname(path), path)
})
