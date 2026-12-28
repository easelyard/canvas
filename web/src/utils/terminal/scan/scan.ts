// The files and links a window shows.
import { MAX_CHECKED_PATHS } from '../../../../../shared/window-content.ts'
import { paneTexts } from './lines.ts'
import type { ContentPane, TextWidth } from './screen.ts'
import { detectLinks, linkedFile, linkTarget, namedFiles } from './targets.ts'

/** Keeps the request for a file check within what the server reads. */
const MAX_CHARACTERS = 256 * 1024

export type ScanItem =
  | { id: string; kind: 'file'; path: string }
  | { id: string; kind: 'link'; label: string; url: string }

export interface ScannedPane {
  id: string
  name: string
  cwd?: string
  items: ScanItem[]
}

export interface WindowScan {
  panes: ScannedPane[]
  /** The screen shows more than one scan takes. */
  truncated: boolean
  /** The connection could not check the files, so only links are here. */
  incomplete: boolean
}

/** For each place that may name a file, the first of its paths that is one. */
export type FileCheck = (candidates: string[][]) => Promise<Array<string | null>>

interface Target {
  /** The least certain are left out first when there are too many. */
  breaks: number
  found: { label: string; url: string } | { paths: string[] }
}

function* paneTargets(pane: ContentPane, width: TextWidth): Generator<Target> {
  for (const { label, url } of pane.links) {
    const target = linkTarget(url)
    yield {
      breaks: 0,
      found:
        target?.kind === 'web'
          ? { label: label.trim() || url, url: target.url }
          : { paths: linkedFile(url) },
    }
  }
  const texts = paneTexts(pane, width)
  for (const text of texts)
    for (const { uri } of detectLinks(text))
      yield { breaks: 0, found: { label: uri, url: new URL(uri).href } }
  for (const text of [...pane.coloured, ...texts])
    for (const { breaks, paths } of namedFiles(text, pane.cwd)) yield { breaks, found: { paths } }
}

/** The different targets of one pane: links first, then files as its texts name them. */
function targetsOf(pane: ContentPane, width: TextWidth): Target[] {
  const targets = new Map<string, Target>()
  for (const target of paneTargets(pane, width)) {
    const { found } = target,
      key = 'url' in found ? found.url : found.paths.join('\n'),
      known = targets.get(key)
    if (known) known.breaks = Math.min(known.breaks, target.breaks)
    else if (key) targets.set(key, target)
  }
  return [...targets.values()]
}

/** Finds what the panes show; a file is kept only where `check` confirms one. */
export async function scanPanes(
  panes: ContentPane[],
  width: TextWidth,
  check: FileCheck,
  signal?: AbortSignal,
): Promise<WindowScan> {
  const shown = panes.map((pane) => ({ pane, targets: targetsOf(pane, width) }))
  const asked: string[][] = []
  /** The targets within the limit; a file's number is its place in `asked`. */
  const places = new Map<Target, number>()
  let room = MAX_CHECKED_PATHS,
    characters = MAX_CHARACTERS,
    truncated = false
  for (const target of shown
    .flatMap(({ targets }) => targets)
    .sort((a, b) => a.breaks - b.breaks)) {
    const { found } = target
    room -= 'url' in found ? 1 : found.paths.length
    if ('paths' in found) characters -= found.paths.join('').length
    if (room < 0 || characters < 0) {
      truncated = true
      break
    }
    places.set(target, 'url' in found ? -1 : asked.push(found.paths) - 1)
  }
  let files: Array<string | null> = [],
    incomplete = false
  if (asked.length)
    try {
      files = await check(asked)
    } catch (error) {
      if (signal?.aborted) throw error
      incomplete = true
    }
  signal?.throwIfAborted()
  let id = 0
  return {
    truncated,
    incomplete,
    panes: shown.flatMap(({ pane: { id: paneId, name, cwd }, targets }) => {
      const seen = new Set<string>()
      const items = targets.flatMap<ScanItem>((target) => {
        const place = places.get(target)
        if (place === undefined) return []
        if ('url' in target.found) return [{ id: String(++id), kind: 'link', ...target.found }]
        const path = files[place]
        if (!path || seen.has(path)) return []
        seen.add(path)
        return [{ id: String(++id), kind: 'file', path }]
      })
      return items.length ? [{ id: paneId, name, cwd, items }] : []
    }),
  }
}
