/** The terminal an Asset belongs to: a connection, optionally one of its windows. */
export interface AssetAssociation {
  sourceId: string
  windowId?: string
}

/** How content came into Canvas: a browser upload, the CLI, a recording, or a scan's save. */
export type ProvenanceKind = 'upload' | 'cli' | 'recording' | 'scan'
export const provenanceKinds = [
  'upload',
  'cli',
  'recording',
  'scan',
] as const satisfies readonly ProvenanceKind[]

/**
 * Where one write came from, recorded when it is made and never changed. It is independent of the
 * Asset's association, which can move: the names are those of the terminal the content came from,
 * as they were then. A browser upload comes from no terminal and names none.
 */
export interface AssetProvenance {
  kind: ProvenanceKind
  /** Names when written, kept after renames and removal. */
  connection?: string
  window?: string
  /** The path on the connection it was read from (cli, scan). */
  path?: string
  /** "Make current" wrote this version from an older one. */
  restoredFrom?: number
}

export interface AssetVersionView {
  version: number
  hash: string
  size: number
  createdAt: number
  provenance: AssetProvenance
  /** Read from a connection, so HTML can be previewed from its original directory. */
  sourcePreview?: true
}

export interface AssetFileView {
  /** A relative POSIX path; a `/` places the file in a folder of the Asset. */
  path: string
  mime: string
  current: AssetVersionView
  /** Retained versions, newest first; the first is `current`. */
  versions: AssetVersionView[]
}

export interface AssetView {
  id: string
  createdAt: number
  /** Changed files, description or association move this. */
  updatedAt: number
  /** When a terminal last sent files into it; browsers announce each such change. */
  pushedAt?: number
  /** The write that created it: its first files' provenance, with a path when it was one file. */
  provenance: AssetProvenance
  description: string
  sourceId?: string
  windowId?: string
  files: AssetFileView[]
}

/** A file's name, without the folders of its path. */
export const assetFileName = (path: string) => path.slice(path.lastIndexOf('/') + 1)

/**
 * What an Asset is called, wherever it is named: the first line of its description, else its one
 * file, else the one folder that holds every file (named as a file manager names a folder, with
 * no separator after it), else its files by their count, which each reader says in its language.
 */
export type AssetName =
  { kind: 'description' | 'file' | 'folder'; label: string } | { kind: 'files'; count: number }

export function assetName(asset: {
  description: string
  files: ReadonlyArray<{ path: string }>
}): AssetName {
  const text = asset.description.trim()
  if (text) return { kind: 'description', label: text.split('\n')[0]! }
  const [first, ...rest] = asset.files
  if (first && !rest.length) return { kind: 'file', label: assetFileName(first.path) }
  const top = new Set(asset.files.map((file) => file.path.split('/')[0]!))
  return first?.path.includes('/') && top.size === 1
    ? { kind: 'folder', label: [...top][0]! }
    : { kind: 'files', count: asset.files.length }
}

export const assetSize = (asset: Pick<AssetView, 'files'>) =>
  asset.files.reduce((total, file) => total + file.current.size, 0)

/** How a timeline orders Assets, newest first: by creation or by last change. */
export type AssetOrder = 'created' | 'updated'
/** How many Assets a timeline page holds; the first is too small to need a pager for most. */
export const assetPageSizes = [15, 50, 100] as const
export const maxAssetPageSize = assetPageSizes.at(-1)!
export const defaultAssetPageSize = 50

/** One page of a timeline. */
export interface AssetPage {
  items: AssetView[]
  total: number
  /** From 1; the page holding the focused Asset when one was asked for. */
  page: number
}

/** A terminal sending files into an Asset, as a notice announces it. */
export interface AssetPush {
  id: string
  pushedAt: number
  name: AssetName
  sourceId?: string
  windowId?: string
}

/** What every browser holds of the Assets; timelines fetch their pages. */
export interface AssetSummary {
  /** Changes with every change to an Asset: a timeline fetches its page again. */
  revision: number
  count: number
  /** Assets changed since the Assets page or their terminal's list was last opened. */
  unread: number
  /** Terminals, as `sourceId/windowId`, whose Assets changed since either was last opened. */
  unseen: string[]
  /** The latest pushes from terminals, newest first. */
  pushes: AssetPush[]
}
