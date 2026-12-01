import mimeTypes from 'mime'
import { unzip } from 'fflate'
import { isMarkdownFile } from '../notes/markdown'

// A site in an Asset: which Assets hold one, where it starts, which of its files a request names,
// and how a `.zip` of one unpacks. The site preview answers only from what these rules select.

/** A folder's page, in order: a web page, then Markdown, then a repository's README. */
export const siteEntries = ['index.html', 'index.md', 'README.md']

/**
 * The page of a folder of `paths` (`''` for the top): the first of `siteEntries` it holds, its name
 * in any case, as GitHub finds a README; a name written exactly wins over another case of it.
 */
export function folderPage(paths: Iterable<string>, folder: string): string | undefined {
  const prefix = folder ? `${folder}/` : ''
  const names = new Map<string, string>()
  for (const path of paths) {
    const name = path.slice(prefix.length)
    if (!path.startsWith(prefix) || name.includes('/')) continue
    const key = name.toLowerCase()
    if (!names.has(key) || siteEntries.includes(name)) names.set(key, path)
  }
  return siteEntries.map((name) => names.get(name.toLowerCase())).find((path) => path !== undefined)
}

/** Where a site's files are, as paths under `root`, and the path it opens at. */
export interface SiteLayout {
  root: string
  entry: string
}
export type SitePlan = ({ kind: 'files' } & SiteLayout) | { kind: 'archive'; path: string }

const html = /\.html?$/iu

/**
 * A site's files sit under the folders every one of them shares, so a folder kept as it was
 * previews as the site it holds. Its entry is its one web page, or the first of `siteEntries`.
 */
export function siteLayout(paths: readonly string[]): SiteLayout | undefined {
  let root = ''
  for (;;) {
    const top = paths[0]?.slice(root.length).split('/')[0]
    if (!top || !paths.every((path) => path.startsWith(`${root}${top}/`))) break
    root += `${top}/`
  }
  const names = paths.map((path) => path.slice(root.length))
  const entry = names.length === 1 && html.test(names[0]!) ? names[0] : folderPage(names, '')
  return entry === undefined ? undefined : { root: root.slice(0, -1), entry: `/${entry}` }
}

/**
 * What the preview shows of an Asset: one web page, one `.zip`, or several files with an entry. A
 * single Markdown file is no site; the card renders it in place.
 */
export function sitePlan(paths: readonly string[]): SitePlan | undefined {
  if (paths.length === 1 && /\.zip$/iu.test(paths[0]!)) return { kind: 'archive', path: paths[0]! }
  if (paths.length === 1 && !html.test(paths[0]!)) return
  const layout = siteLayout(paths)
  return layout && { kind: 'files', ...layout }
}

/** The path a file of an Asset has in its site, if it is a page of it: HTML or Markdown. */
export function sitePage(plan: SitePlan | undefined, path: string): string | undefined {
  if (plan?.kind !== 'files' || !(html.test(path) || isMarkdownFile(path))) return
  if (!plan.root) return `/${path}`
  return path.startsWith(`${plan.root}/`) ? path.slice(plan.root.length) : undefined
}

/**
 * The file a request names, as a path under the site's root, as a static host finds it: a folder
 * is its page, a page may be named without `.html`, and a folder named without its slash moves to
 * it, so its relative links resolve. Anything that climbs, repeats a separator or names nothing
 * the site has gets no answer.
 */
export function resolveSitePath(
  pathname: string,
  files: { has(path: string): boolean; keys(): Iterable<string> },
): { path: string } | { redirect: string } | undefined {
  let parts: string[]
  try {
    parts = decodeURIComponent(pathname).split('/')
  } catch {
    return
  }
  if (pathname.length > 4096 || parts.shift() !== '') return
  const folder = parts.at(-1) === ''
  if (folder) parts.pop()
  if (parts.some((part) => !part || part === '.' || part === '..' || part.includes('\0'))) return
  const base = parts.join('/'),
    page = folderPage(files.keys(), base)
  if (folder) return page === undefined ? undefined : { path: page }
  if (files.has(base)) return { path: base }
  if (files.has(`${base}.html`)) return { path: `${base}.html` }
  return page === undefined ? undefined : { redirect: `${pathname}/` }
}

/** The type a static host gives a file by its name; text is UTF-8, as the files are written. */
export function siteContentType(path: string): string {
  if (isMarkdownFile(path)) return 'text/markdown; charset=utf-8'
  const type = mimeTypes.getType(path) || 'application/octet-stream'
  return /^text\/|^application\/(?:json|xml|manifest\+json)$|\+xml$/u.test(type)
    ? `${type}; charset=utf-8`
    : type
}

/** What an archive may unpack to, as its entries declare it; unpacking writes no more than that. */
export const maxSiteBytes = 256 * 1024 * 1024
export const maxSiteFiles = 10_000
export class SiteArchiveError extends Error {
  constructor(readonly reason: 'large' | 'unreadable' | 'empty') {
    super(`Site archive ${reason}`)
  }
}

/**
 * The files of a `.zip`, by path, inflated off the main thread (fflate). Folders, macOS resource
 * forks and names that are not plain relative paths are left out; an archive that would unpack
 * beyond the limits is refused whole.
 */
export function unpackSite(archive: Uint8Array): Promise<Map<string, Uint8Array>> {
  let bytes = 0,
    count = 0
  return new Promise((resolve, reject) => {
    const filter = ({ name, originalSize }: { name: string; originalSize: number }) => {
      const parts = name.split('/')
      if (
        name.endsWith('/') ||
        parts[0] === '__MACOSX' ||
        name.includes('\\') ||
        parts.some((part) => !part || part === '.' || part === '..' || part.includes('\0'))
      )
        return false
      bytes += originalSize
      return ++count <= maxSiteFiles && bytes <= maxSiteBytes
    }
    unzip(archive, { filter }, (error, files) => {
      if (error) reject(new SiteArchiveError('unreadable'))
      else if (count > maxSiteFiles || bytes > maxSiteBytes) reject(new SiteArchiveError('large'))
      else resolve(new Map(Object.entries(files)))
    })
  })
}

/**
 * The subdomain label of an Asset's site: the same for one Asset of one Canvas server in every
 * browser, and a different origin, with its own storage and service worker, for every other (only
 * cookies a site sets for the whole zone reach the others). Base32 of 160 bits of SHA-256 is 32
 * lowercase letters and digits, a valid DNS label.
 */
export async function siteLabel(apiBase: string, assetId: string): Promise<string> {
  const digest = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${apiBase}\n${assetId}`)),
  )
  let label = ''
  for (let bit = 0; bit < 160; bit += 5) {
    const byte = bit >> 3,
      value = (((digest[byte]! << 8) | digest[byte + 1]!) >> (11 - (bit & 7))) & 31
    label += 'abcdefghijklmnopqrstuvwxyz234567'[value]
  }
  return label
}

/**
 * The origin of a site from the build's template (`VITE_CANVAS_SITE_PREVIEW`, such as
 * `https://{id}.fwd.qzz.io`): HTTPS, or HTTP on a `localhost` subdomain for a local Worker, with the
 * label as the whole first part of the host and nothing after it.
 */
export function siteOrigin(template: string | undefined, label: string): string | undefined {
  const address = template?.replace('{id}', label)
  if (!address || address === template) return
  try {
    const url = new URL(address)
    const secure =
      url.protocol === 'https:' || (url.protocol === 'http:' && url.hostname.endsWith('.localhost'))
    return secure &&
      url.hostname.startsWith(`${label}.`) &&
      address.replace(/\/$/u, '') === url.origin
      ? url.origin
      : undefined
  } catch {
    return
  }
}
