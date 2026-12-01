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
export type SitePreviewShellMessage =
  | { type: 'ready' }
  /** The browser refused the service worker; `reason` is what it said. */
  | { type: 'blocked'; reason: string }
  | { type: 'fetch'; id: number; path: string }

/** Page → shell over the port: an answer, another path to show, or the site changed. */
export type SitePreviewPageMessage =
  | ({ type: 'response'; id: number } & SitePreviewAnswer)
  | { type: 'open'; entry: string }
  | { type: 'reload' }

/** What one request of the site gets. A `location` redirects; the body travels transferred. */
export interface SitePreviewAnswer {
  status: number
  contentType?: string
  location?: string
  body?: ArrayBuffer
}

/** Service worker → shell, with a port for the answer: one request of a document it serves. */
export interface SitePreviewFetch {
  type: 'canvas-site:fetch'
  path: string
}
