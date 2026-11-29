import type { AssetFileView } from '../../../../shared/assets'

/** A row of an Asset's file tree: a folder, or a file. */
export interface AssetTreeNode {
  /** A folder's path with its trailing `/`, or a file's path: unique within the Asset. */
  key: string
  label: string
  file?: AssetFileView
  children?: AssetTreeNode[]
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
 * order; a folder that holds only one folder shares its row, as `a/b`.
 */
export function assetTree(files: readonly AssetFileView[]): AssetTreeNode[] {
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
        while (!inner.files.length && inner.folders.size === 1) {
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
