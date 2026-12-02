import test from 'node:test'
import assert from 'node:assert/strict'
import type { AssetFileView } from '../../../../shared/assets'
import {
  ASSET_ROOT,
  assetTree,
  cardRows,
  folderTrail,
  iconRoot,
  levelFiles,
  listRows,
  treeFiles,
  treeFolders,
  type AssetTreeNode,
} from './asset-tree.ts'

const file = (path: string): AssetFileView => {
  const current = {
    version: 1,
    hash: path,
    size: 1,
    createdAt: 0,
    provenance: { kind: 'upload' as const },
  }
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
  assert.deepEqual(outline(cardRows({ description: '', files })), ['a.html', 'b.css'])
  assert.deepEqual(outline(cardRows({ description: 'Report', files })), [
    { site: ['a.html', 'b.css'] },
  ])
  // The header names the folder pushed; the folders inside still merge in the tree, not with it.
  const nested = ['site/data/a.csv', 'site/data/b.csv'].map(file)
  assert.deepEqual(outline(cardRows({ description: '', files: nested })), [
    { data: ['a.csv', 'b.csv'] },
  ])
  // A name that only happens to match a folder strips nothing.
  assert.deepEqual(outline(cardRows({ description: 'site', files })), [
    { site: ['a.html', 'b.css'] },
  ])
})

test('every view of one list of files shares its tree', () => {
  const files = ['a/x', 'b/y'].map(file)
  assert.equal(assetTree(files), assetTree(files))
  assert.notEqual(assetTree(files), assetTree(files, false))
  assert.notEqual(assetTree(files), assetTree([...files]))
})

test('a folder trail leads from the top to the folder shown', () => {
  const tree = assetTree(['a/b/c.txt', 'a/b/d/e.txt', 'a/f.txt'].map(file))
  const keys = (key: string) => folderTrail(tree, key).map((node) => node.key)
  assert.deepEqual(keys(''), [])
  assert.deepEqual(keys('a/b/d/'), ['a/', 'a/b/', 'a/b/d/'])
  // A folder that is gone leaves the trail at the deepest one still there.
  assert.deepEqual(keys('a/b/gone/'), ['a/', 'a/b/'])
})

test('an icon view always has a row over the tiles, one file as its own row', () => {
  const count = (files: number) => `${files} files`
  const label = (node: AssetTreeNode) => [
    node.key,
    node.label,
    (node.children ?? []).map((child) => child.label),
  ]
  // One file is its own row, named once there; its tile below carries no caption.
  assert.deepEqual(label(iconRoot([file('a.png')], '', count)), [ASSET_ROOT, 'a.png', ['a.png']])
  assert.equal(iconRoot([file('a.png')], '', count).icon, 'a.png')
  assert.deepEqual(label(iconRoot(['site/a.html', 'site/b.css'].map(file), '', count)), [
    'site/',
    'site',
    ['a.html', 'b.css'],
  ])
  assert.deepEqual(label(iconRoot([file('a.png')], 'Report', count)), [
    ASSET_ROOT,
    'Report',
    ['a.png'],
  ])
})

test('icon views enter one folder at a time, as a file manager does', () => {
  const files = ['site/data/2026/11/results.csv', 'site/index.html'].map(file)
  const count = (n: number) => `${n} files`
  // The tree merges the chain; the icon view keeps each folder, so no name holds a separator.
  assert.deepEqual(outline(assetTree(files)), [
    { site: [{ 'data/2026/11': ['results.csv'] }, 'index.html'] },
  ])
  const root = iconRoot(files, '', count)
  assert.deepEqual(outline(root.children!), [
    { data: [{ '2026': [{ '11': ['results.csv'] }] }] },
    'index.html',
  ])
  assert.deepEqual(outline(cardRows({ description: '', files }, false)), [
    { data: [{ '2026': [{ '11': ['results.csv'] }] }] },
    'index.html',
  ])
})

test('a preview steps through the files of its own folder only, in the order the tree shows', () => {
  const files = [
    'b.txt',
    'file10.png',
    'docs/a.md',
    'file2.png',
    'docs/deep/c.md',
    'docs/b.md',
  ].map(file)
  const paths = (path: string) => levelFiles(files, path).map((item) => item.path)
  assert.deepEqual(paths('file10.png'), ['b.txt', 'file2.png', 'file10.png'])
  assert.deepEqual(paths('docs/b.md'), ['docs/a.md', 'docs/b.md'])
  assert.deepEqual(paths('docs/deep/c.md'), ['docs/deep/c.md'])
  // A folder that holds only one folder still steps by its own level, merged or not in a tree.
  assert.deepEqual(levelFiles(['x/y/one.md', 'x/y/two.md'].map(file), 'x/y/two.md').length, 2)
  assert.deepEqual(paths('missing.txt'), [])
})
