/**
 * A window streamed live to an asciinema server, as every browser on that window sees it. The
 * server owns the stream, as it owns a recording; this is what browsers are told about it, over
 * the window's terminal channel like capture state and recording.
 */
export interface LiveDescriptor {
  /** The asciinema server the window streams to, as Canvas names it. */
  serverId: string
  /** The stream's own page, which anyone may open and follow. */
  url: string
  /** Wall-clock milliseconds when the stream began. */
  startedAt: number
  /** How long it has streamed, as the server last counted it: the menu says it while it runs. */
  ms: number
}

/** The live state of a window: no stream, or one. */
export interface LiveState {
  type: 'live'
  live: LiveDescriptor | null
}

/** A server Canvas may stream to, as a browser is told of it: never its credential. */
export interface LiveServerSummary {
  id: string
  url: string
  /** Whether Canvas holds a credential the server accepts. */
  authorized: boolean
  /** Whether a window streams to it now: its credential is not reset or forgotten under one. */
  streaming: boolean
}

/** A stream on a server, as the picker lists it. */
export interface LiveStreamSummary {
  id: string
  url: string
  title?: string
  /** Whether someone streams to it now. */
  live: boolean
}

/** How a stream request ended, as the browser that asked is told. */
export type LiveStop = { ok: true } | { ok: false; reason: 'refused' }

/**
 * A page Canvas may put behind a link: http or https, or nothing. A server names the page, and a
 * URL of any other scheme — `javascript:` above all — is not one to open, copy or show.
 */
export function livePageUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : undefined
  } catch {
    return undefined
  }
}

/**
 * A stream's public id, as the server's own pages show it: the start of the last segment of its
 * page's address — the part a person matches against the link — never the server's own number,
 * which its pages do not use. A page that names nothing falls back to the number the server gave.
 */
export function liveStreamShortId(id: string, url: string, length = 4): string {
  try {
    const last = new URL(url).pathname.split('/').filter(Boolean).at(-1)
    if (last) return last.slice(0, length)
  } catch {
    /* Not an address: the server's own id is all there is. */
  }
  return id
}

/** The server every Canvas knows before any is added: asciinema's own. */
export const defaultLiveServer = { id: 'asciinema.org', url: 'https://asciinema.org' } as const
