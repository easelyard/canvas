import type { AssetFileView } from '../../../../shared/assets'

/** A row of an Asset's file tree: a folder, or a file. */
export interface AssetTreeNode {
  /** A folder's path with its trailing `/`, or a file's path: unique within the Asset. */
  key: string
  label: string
  file?: AssetFileView
  children?: AssetTreeNode[]
  /** The name whose icon a root shows when it stands for one file rather than the Asset. */
  icon?: string
}

interface Folder {
  folders: Map<string, Folder>
  files: AssetFileView[]
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
const byName = (a: string, b: string) => collator.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0)
const nameOf = (file: AssetFileView) => file.path.slice(file.path.lastIndexOf('/') + 1)

/**
 * The files as VSCode's explorer shows a folder: folders first, then files, each in natural name
 * order; a folder that holds only one folder shares its row, as `a/b`. Icon views do not merge
 * folders: as in a file manager, each is entered on its own.
 */
export function assetTree(files: readonly AssetFileView[], compact = true): AssetTreeNode[] {
  const top: Folder = { folders: new Map(), files: [] }
  for (const file of files) {
    let folder = top
    for (const part of file.path.split('/').slice(0, -1)) {
      let inner = folder.folders.get(part)
      if (!inner) folder.folders.set(part, (inner = { folders: new Map(), files: [] }))
      folder = inner
    }
    folder.files.push(file)
  }
  const nodes = (folder: Folder, prefix: string): AssetTreeNode[] => [
    ...[...folder.folders]
      .sort(([a], [b]) => byName(a, b))
      .map(([name, inner]) => {
        let label = name
        let key = `${prefix}${name}/`
        while (compact && !inner.files.length && inner.folders.size === 1) {
          const [next, deeper] = [...inner.folders][0]!
          label += `/${next}`
          key += `${next}/`
          inner = deeper
        }
        return { key, label, children: nodes(inner, key) }
      }),
    ...folder.files
      .sort((a, b) => byName(nameOf(a), nameOf(b)))
      .map((file) => ({ key: file.path, label: nameOf(file), file })),
  ]
  return nodes(top, '')
}

/** The files in the order the tree shows them. */
export const treeFiles = (nodes: readonly AssetTreeNode[]): AssetFileView[] =>
  nodes.flatMap((node) => (node.file ? [node.file] : treeFiles(node.children ?? [])))

/** Every folder's key, outermost first. */
export const treeFolders = (nodes: readonly AssetTreeNode[]): string[] =>
  nodes.flatMap((node) => (node.children ? [node.key, ...treeFolders(node.children)] : []))

/** The key of a root that stands for a whole Asset in a list. */
export const ASSET_ROOT = '/'

/**
 * How a list shows one Asset, always as one row that can fold: its description over the files,
 * else its one file or top folder, else a root standing for them all, named by `count`.
 */
export function listRows(
  files: readonly AssetFileView[],
  description: string | undefined,
  count: (files: number) => string,
): AssetTreeNode[] {
  const tree = assetTree(files)
  const text = description?.trim()
  if (text) return [{ key: ASSET_ROOT, label: text.split('\n')[0]!, children: tree }]
  return tree.length === 1
    ? tree
    : [{ key: ASSET_ROOT, label: count(files.length), children: tree }]
}

/**
 * How an icon view shows one Asset in a list: always a row over its tiles, so nothing mixes rows
 * and tiles. The row is the description, else the one top folder, else, for one file, the file
 * itself (its tile then needs no caption), else a root named by the count.
 */
export function iconRoot(
  files: readonly AssetFileView[],
  description: string | undefined,
  count: (files: number) => string,
): AssetTreeNode {
  const tree = assetTree(files, false)
  const text = description?.trim()
  if (text) return { key: ASSET_ROOT, label: text.split('\n')[0]!, children: tree }
  if (tree.length === 1 && tree[0]!.children) return tree[0]!
  if (tree.length === 1)
    return { key: ASSET_ROOT, label: tree[0]!.label, icon: tree[0]!.label, children: tree }
  return { key: ASSET_ROOT, label: count(files.length), children: tree }
}

/** How a card shows an Asset under its header: a top folder the header names is not repeated. */
export function cardRows(
  files: readonly AssetFileView[],
  name: string,
  compact = true,
): AssetTreeNode[] {
  const tree = assetTree(files, compact)
  return tree.length === 1 && tree[0]!.children && tree[0]!.label === name
    ? tree[0]!.children
    : tree
}

/** The folders from the top down to `key`; an unknown key ends at the deepest known one. */
export function folderTrail(nodes: readonly AssetTreeNode[], key: string): AssetTreeNode[] {
  const trail: AssetTreeNode[] = []
  let level = nodes
  while (key) {
    const folder = level.find((node) => node.children && key.startsWith(node.key))
    if (!folder) break
    trail.push(folder)
    if (folder.key === key) break
    level = folder.children!
  }
  return trail
}
