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

/** The server every Canvas knows before any is added: asciinema's own. */
export const defaultLiveServer = { id: 'asciinema.org', url: 'https://asciinema.org' } as const
