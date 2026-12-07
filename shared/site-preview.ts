// The site preview runs a site on an origin of its own, one subdomain per Asset. The Canvas page
// hands that origin one ZIP of the site, which its service worker serves from then on, so the site
// keeps working after Canvas closes. These are the messages between the Canvas page and the
// origin's boot page, between that page and its site frame, and between it and its worker.

/** The preview origin's own folder: its boot page, worker and rendered pages; never a site's. */
export const sitePreviewFolder = '/__canvas__/'
/** The page Canvas opens first: it compares versions, receives the ZIP and starts the site. */
export const sitePreviewBoot = `${sitePreviewFolder}boot.html`
/** The origin's Cache Storage: the site's ZIP, and the manifest describing it. */
export const sitePreviewCache = 'canvas-site'
export const sitePreviewManifestKey = `${sitePreviewFolder}site.json`
export const sitePreviewZipKey = `${sitePreviewFolder}site.zip`

/** Boot page → Canvas by `postMessage`, carrying nothing: loaded and waiting for its port. */
export interface SitePreviewReady {
  type: 'canvas-site:ready'
}

/** One file of the site: its path in the site, and the ZIP entry that holds it. */
export interface SitePreviewManifestFile {
  path: string
  entry: string
  size: number
  modified?: number
}

/**
 * What the origin keeps of the site, and what its worker serves from. It is written only after the
 * ZIP is, so a manifest that is there always describes a ZIP that is complete.
 */
export interface SitePreviewManifest {
  /** The site's content: the same for two loads of the same files, different for any change. */
  version: string
  title: string
  kind: 'files' | 'archive'
  /** The ZIP prefix the site's paths are under, `''` for none. */
  root: string
  /** The site path it opens at, as it is served. */
  entry: string
  /** The bytes the transfer carries, as far as Canvas knows them before it starts. */
  total: number
  files: SitePreviewManifestFile[]
  complete: true
}

/** Canvas → boot page by `postMessage` before the handshake: the site is being prepared. */
export interface SitePreviewPending {
  type: 'canvas-site:pending'
}

/** Canvas → boot page by `postMessage`, with the port every later message travels. */
export interface SitePreviewInit {
  type: 'canvas-site:init'
  manifest: Omit<SitePreviewManifest, 'complete'>
}

/** Canvas → boot over the port: where the site is, and whether its own history can move. */
export interface SitePreviewLocationMessage {
  type: 'location'
  /** The site's path with its query and fragment, without the preview's own `force_dir_view`. */
  path: string
  canBack: boolean
  canForward: boolean
}

/** Boot page → Canvas over the port: the ZIP is wanted, a chunk is taken, the site is showing, or it failed. */
export type SitePreviewBootMessage =
  | { type: 'transfer' }
  | { type: 'canvas-site:ack' }
  | { type: 'showing' }
  | { type: 'failed'; reason: string }
  | SitePreviewLocationMessage

/** Canvas → boot over the port: the ZIP's bytes and their end, or a site navigation. */
export type SitePreviewBootCommand =
  | { type: 'canvas-site:size'; total: number }
  | { type: 'canvas-site:chunk'; body: ArrayBuffer }
  | { type: 'canvas-site:end' }
  | { type: 'canvas-site:abort' }
  | { type: 'update'; manifest: Omit<SitePreviewManifest, 'complete'> }
  | { type: 'open'; entry: string }
  | { type: 'reload' }
  | { type: 'back' }
  | { type: 'forward' }

/** Boot page → its worker: a whole site is now stored, so what the worker held is not current. */
export const sitePreviewStored = 'canvas-site:stored'

/** The query that lists a folder even when it has a page: `?force_dir_view=1`. */
export const forceDirView = 'force_dir_view'

/**
 * A site path as the preview origin serves it. `entry` is a path of the site's files as they are
 * named (`/docs/100%.html`, `/报告 2024.html`), never an address: each segment is encoded here, once,
 * so a `%`, `#`, `?` or space in a name stays part of the name. It resolves only inside `base`.
 */
export function siteUrl(entry: string, base: string): URL | undefined {
  try {
    const origin = new URL(base).origin
    const url = new URL(entry.split('/').map(encodeURIComponent).join('/'), origin)
    return url.origin === origin ? url : undefined
  } catch {
    return undefined
  }
}

/** The path a site address names, as its files are named: what the preview's path bar shows. */
export function sitePathOf(pathname: string): string {
  try {
    return decodeURIComponent(pathname)
  } catch {
    return pathname
  }
}

/** A folder of the site, as a static host lists one that has no page. */
export interface SiteListing {
  /** The folder under the site's root, `''` for the top. */
  path: string
  /** Its folders, then its files, in the order the Asset's tree shows them. A size or time the
   * site does not know is left out. */
  entries: Array<{ name: string; folder: boolean; size?: number; modified?: number }>
}
