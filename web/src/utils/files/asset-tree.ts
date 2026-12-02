import { toRaw } from 'vue'
import { assetName, type AssetFileView, type AssetView } from '../../../../shared/assets'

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
/** Natural name order, as the tree sorts each level: `file2` before `file10`, any case together. */
export const byName = (a: string, b: string) =>
  collator.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0)
const nameOf = (file: AssetFileView) => file.path.slice(file.path.lastIndexOf('/') + 1)

function folders(files: readonly AssetFileView[]): Folder {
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
  return top
}

function nodes(folder: Folder, prefix: string, compact: boolean): AssetTreeNode[] {
  return [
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
        return { key, label, children: nodes(inner, key, compact) }
      }),
    ...folder.files
      .sort((a, b) => byName(nameOf(a), nameOf(b)))
      .map((file) => ({ key: file.path, label: nameOf(file), file })),
  ]
}

// A tree is built once for each list of files, however many views ask for it: a page, and each
// state the server sends, replace their lists rather than change them. Callers never change a tree.
type Trees = WeakMap<readonly AssetFileView[], AssetTreeNode[]>
function kept(store: Trees, files: readonly AssetFileView[], build: () => AssetTreeNode[]) {
  const raw = toRaw(files)
  let tree = store.get(raw)
  if (!tree) store.set(raw, (tree = build()))
  return tree
}
// By shape: merged or not, and for cards whether the header names the one folder.
const trees: Trees[] = [new WeakMap(), new WeakMap()]
const cards: Trees[] = [new WeakMap(), new WeakMap(), new WeakMap(), new WeakMap()]

/**
 * The files as VSCode's explorer shows a folder: folders first, then files, each in natural name
 * order; a folder that holds only one folder shares its row, as `a/b`. Icon views do not merge
 * folders: as in a file manager, each is entered on its own.
 */
export const assetTree = (files: readonly AssetFileView[], compact = true): AssetTreeNode[] =>
  kept(trees[Number(compact)]!, files, () => nodes(folders(files), '', compact))

/** The files in the order the tree shows them. */
export const treeFiles = (nodes: readonly AssetTreeNode[]): AssetFileView[] =>
  nodes.flatMap((node) => (node.file ? [node.file] : treeFiles(node.children ?? [])))

/**
 * The files beside `path`, in its own folder and none deeper, in the order the tree shows them:
 * what a preview steps through. Empty when no file is at `path`.
 */
export function levelFiles(files: readonly AssetFileView[], path: string): AssetFileView[] {
  let level = assetTree(files, false)
  for (const part of path.split('/').slice(0, -1)) {
    const folder = level.find((node) => node.children && node.label === part)
    if (!folder) return []
    level = folder.children!
  }
  const siblings = level.flatMap((node) => (node.file ? [node.file] : []))
  return siblings.some((file) => file.path === path) ? siblings : []
}

/** Every folder's key, outermost first. */
export const treeFolders = (nodes: readonly AssetTreeNode[]): string[] =>
  nodes.flatMap((node) => (node.children ? [node.key, ...treeFolders(node.children)] : []))

/** A folder's path as a file manager writes it, with no separator after it. */
export const folderPath = (key: string) => key.replace(/\/$/u, '')

/** The name whose icon a row or a tile shows: a folder's key ends in `/`, which FileIcon reads. */
export const nodeIcon = (node: AssetTreeNode) =>
  node.icon ?? (node.children ? node.key : node.label)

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

/**
 * How a card shows an Asset under its header. When the Asset is named by its one folder, the
 * header is that folder and the rows are what it holds, merged in the tree from there down.
 */
export function cardRows(
  asset: Pick<AssetView, 'description' | 'files'>,
  compact = true,
): AssetTreeNode[] {
  const named = assetName(asset).kind === 'folder'
  return kept(cards[Number(compact) * 2 + Number(named)]!, asset.files, () => {
    const top = folders(asset.files)
    const [only] = top.folders
    return named && only ? nodes(only[1], `${only[0]}/`, compact) : nodes(top, '', compact)
  })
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
