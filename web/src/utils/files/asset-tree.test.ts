import test from 'node:test'
import assert from 'node:assert/strict'
import type { AssetFileView } from '../../../../shared/assets'
import {
  ASSET_ROOT,
  assetTree,
  cardRows,
  folderTrail,
  listRows,
  treeFiles,
  treeFolders,
  type AssetTreeNode,
} from './asset-tree.ts'

const file = (path: string): AssetFileView => {
  const current = { version: 1, hash: path, size: 1, createdAt: 0 }
  return { path, mime: 'text/plain', current, versions: [current] }
}
const outline = (nodes: AssetTreeNode[]): unknown[] =>
  nodes.map((node) => (node.children ? { [node.label]: outline(node.children) } : node.label))

test('folders come first, then files, each in natural name order', () => {
  const tree = assetTree(['b.txt', 'file10.png', 'z/a.md', 'file2.png', 'A/c.md'].map(file))
  assert.deepEqual(outline(tree), [
    { A: ['c.md'] },
    { z: ['a.md'] },
    'b.txt',
    'file2.png',
    'file10.png',
  ])
})

test("a folder's files gather under one row wherever they were pushed", () => {
  const tree = assetTree(['a/x', 'b/y', 'a/z'].map(file))
  assert.deepEqual(outline(tree), [{ a: ['x', 'z'] }, { b: ['y'] }])
})

test('a folder that holds only one folder shares its row', () => {
  const tree = assetTree(
    ['src/main/java/App.java', 'src/main/java/Util.java', 'README.md'].map(file),
  )
  assert.deepEqual(outline(tree), [{ 'src/main/java': ['App.java', 'Util.java'] }, 'README.md'])
  assert.equal(tree[0]!.key, 'src/main/java/')
  // A folder with a file of its own keeps its row.
  assert.deepEqual(outline(assetTree(['a/b/c.txt', 'a/d.txt'].map(file))), [
    { a: [{ b: ['c.txt'] }, 'd.txt'] },
  ])
})

test('keys are paths: folders end in a slash, files keep their path', () => {
  const tree = assetTree(['docs/guide/intro.md', 'docs/index.md'].map(file))
  assert.deepEqual(treeFolders(tree), ['docs/', 'docs/guide/'])
  assert.deepEqual(
    treeFiles(tree).map((item) => item.path),
    ['docs/guide/intro.md', 'docs/index.md'],
  )
})

test('one file is the whole tree', () => {
  const tree = assetTree([file('修改意见1117-01.docx')])
  assert.deepEqual(outline(tree), ['修改意见1117-01.docx'])
  assert.deepEqual(treeFolders(tree), [])
})

test('a list shows every Asset as one row that folds', () => {
  const count = (files: number) => `${files} files`
  // One file, or one top folder, is that row.
  assert.deepEqual(outline(listRows([file('a.png')], '', count)), ['a.png'])
  assert.deepEqual(outline(listRows(['site/a.html', 'site/b.css'].map(file), '', count)), [
    { site: ['a.html', 'b.css'] },
  ])
  // Several files stand under a root named by their count.
  const flat = listRows(['b.png', 'a.png'].map(file), undefined, count)
  assert.deepEqual(outline(flat), [{ '2 files': ['a.png', 'b.png'] }])
  assert.equal(flat[0]!.key, ASSET_ROOT)
  // A description is the root, its first line the name.
  assert.deepEqual(outline(listRows([file('a.png')], 'Report\nmore', count)), [
    { Report: ['a.png'] },
  ])
})

test('a card does not repeat the folder its header names', () => {
  const files = ['site/a.html', 'site/b.css'].map(file)
  assert.deepEqual(outline(cardRows(files, 'site/')), ['a.html', 'b.css'])
  assert.deepEqual(outline(cardRows(files, 'Report')), [{ site: ['a.html', 'b.css'] }])
})

test('a folder trail leads from the top to the folder shown', () => {
  const tree = assetTree(['a/b/c.txt', 'a/b/d/e.txt', 'a/f.txt'].map(file))
  const keys = (key: string) => folderTrail(tree, key).map((node) => node.key)
  assert.deepEqual(keys(''), [])
  assert.deepEqual(keys('a/b/d/'), ['a/', 'a/b/', 'a/b/d/'])
  // A folder that is gone leaves the trail at the deepest one still there.
  assert.deepEqual(keys('a/b/gone/'), ['a/', 'a/b/'])
})
