// The site preview runs a site on an origin of its own, one subdomain per Asset, and that origin
// holds nothing: its shell hands every request of the site to the Canvas page that embeds it, which
// answers from the Asset. These are the messages between the three: the page, the shell, and the
// shell's service worker.

/** The shell: the only page the preview origin serves. Its service worker and the Markdown page's
 * script and style sit beside it, and nothing of a site can live under this folder. */
export const sitePreviewFolder = '/__canvas__/'
export const sitePreviewShell = `${sitePreviewFolder}shell.html`

/** Shell → page by `postMessage`, carrying nothing: loaded and waiting for its port. */
export interface SitePreviewReady {
  type: 'canvas-site:ready'
}
/** Page → shell by `postMessage`, with the port every later message travels: show this path,
 * under this title. */
export interface SitePreviewInit {
  type: 'canvas-site:init'
  entry: string
  title: string
}

/** Shell → page over the port. */
/** Shell → page over the port: where the site is now, and whether its own history can move. */
export interface SitePreviewLocationMessage {
  type: 'location'
  /** The site's path with its query and fragment, without the preview's own `force_dir_view`. */
  path: string
  canBack: boolean
  canForward: boolean
}

export type SitePreviewShellMessage =
  | { type: 'ready' }
  /** The browser refused the service worker; `reason` is what it said. */
  | { type: 'blocked'; reason: string }
  /** One request of the site; `dirView` asks for a folder's listing even when it has a page. */
  | { type: 'fetch'; id: number; path: string; dirView: boolean }
  | SitePreviewLocationMessage

/** Page → shell over the port: an answer, another path to show, or the site changed. */
export type SitePreviewPageMessage =
  | ({ type: 'response'; id: number } & SitePreviewAnswer)
  | { type: 'open'; entry: string }
  | { type: 'reload' }
  /** Move the site's own history, as a browser's Back and Forward do. */
  | { type: 'back' }
  | { type: 'forward' }

/** What one request of the site gets. A `location` redirects; the body travels transferred; a
 * `listing` is a folder the service worker writes as a page. */
export interface SitePreviewAnswer {
  status: number
  contentType?: string
  location?: string
  body?: ArrayBuffer
  listing?: SiteListing
}

/** The query that lists a folder even when it has a page: `?force_dir_view=1`. */
export const forceDirView = 'force_dir_view'

/** A folder of the site, as a static host lists one that has no page. */
export interface SiteListing {
  /** The folder under the site's root, `''` for the top. */
  path: string
  /** Its folders, then its files, in the order the Asset's tree shows them. A size or time the
   * site does not know is left out. */
  entries: Array<{ name: string; folder: boolean; size?: number; modified?: number }>
}

/** Service worker → shell, with a port for the answer: one request of a document it serves. */
export interface SitePreviewFetch {
  type: 'canvas-site:fetch'
  path: string
  dirView: boolean
}
