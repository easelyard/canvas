import test from 'node:test'
import assert from 'node:assert/strict'
import type { AssetFileView } from '../../../../shared/assets'
import { assetTree, treeFiles, treeFolders, type AssetTreeNode } from './asset-tree.ts'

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
