import type { Page } from './paging.ts'

/** The terminal an Asset belongs to: a connection, optionally one of its windows. */
export interface AssetAssociation {
  sourceId: string
  windowId?: string
}

/** How content came into Canvas: a browser upload, the CLI, a recording, or a scan's save. */
export const provenanceKinds = ['upload', 'cli', 'recording', 'scan'] as const
export type ProvenanceKind = (typeof provenanceKinds)[number]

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
  /** The title everywhere it is named: a card, a list, a download. */
  name: string
  createdAt: number
  /** Changed files, description or association move this. */
  updatedAt: number
  /** It came or changed since a person last opened it, in any way. */
  unread: boolean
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

/** The size a new Asset card takes; the page places it knowing the size the server gives it. */
export const assetCardSize = { width: 360, height: 280 } as const

/** The longest an Asset's name may be. */
export const MAX_ASSET_NAME = 80

/**
 * A name an Asset may take, or nothing: trimmed, 1–80 characters, never a path or a control
 * character, and never hidden. The name is the title a card, a list and a download say; the
 * description says more underneath it.
 */
export function assetNameValue(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const name = value.trim()
  return name &&
    name.length <= MAX_ASSET_NAME &&
    !name.startsWith('.') &&
    !/[/\x00-\x1f\x7f]/u.test(name)
    ? name
    : undefined
}

/**
 * The name an Asset takes when it is given none: the one folder its files are in, else its first
 * file's own name, so a pushed folder and a pushed file are both named as they are on disk.
 */
export function assetDefaultName(files: ReadonlyArray<{ path: string }>): string {
  const first = files[0]
  if (!first) return 'Asset'
  return assetNameValue(assetFolder(files) ?? assetFileName(first.path)) ?? 'Asset'
}

/** The one folder every file of an Asset lives in, if there is one: a card then shows it merged. */
export function assetFolder(files: ReadonlyArray<{ path: string }>): string | undefined {
  const top = new Set(files.map((file) => file.path.split('/')[0]!))
  return files[0]?.path.includes('/') && top.size === 1 ? [...top][0] : undefined
}

export const assetSize = (asset: Pick<AssetView, 'files'>) =>
  asset.files.reduce((total, file) => total + file.current.size, 0)

/** How a timeline orders Assets, newest first: by creation or by last change. */
export type AssetOrder = 'created' | 'updated'
/** One page of a timeline. */
export type AssetPage = Page<AssetView>

/** A terminal sending files into an Asset, as a notice announces it. */
export interface AssetPush {
  id: string
  pushedAt: number
  name: string
  sourceId?: string
  windowId?: string
}

/** What every browser holds of the Assets; timelines fetch their pages. */
export interface AssetSummary {
  /** Changes with every change to an Asset: a timeline fetches its page again. */
  revision: number
  count: number
  /** Assets that came or changed since a person last opened them. */
  unread: number
  /** Terminals, as `sourceId/windowId`, holding an unread Asset. */
  unseen: string[]
  /** The latest pushes from terminals, newest first. */
  pushes: AssetPush[]
}
