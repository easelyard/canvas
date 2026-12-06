// The page's side of one site preview: the shell in a frame announces itself, gets a port, and asks
// through it for each file the site requests, which the page answers only from the site's own files.
// Each load of the shell gets a port of its own, and only the latest load is answered or failed.
import { shallowRef, type ShallowRef } from 'vue'
import type { AssetView } from '../../../../shared/assets'
import type {
  SitePreviewAnswer,
  SitePreviewInit,
  SitePreviewLocationMessage,
  SitePreviewPageMessage,
  SitePreviewReady,
  SitePreviewShellMessage,
} from '../../../../shared/site-preview'
import {
  resolveSitePath,
  SiteArchiveError,
  siteContentType,
  siteListing,
  type SiteFileFacts,
} from '../../utils/files/site-preview'

export type SiteFailure = 'blocked' | 'timeout' | 'large' | 'unreadable' | 'empty'
export type SiteState =
  { status: 'loading' | 'ready' } | { status: 'failed'; reason: SiteFailure; detail?: string }

/** How long the shell may take to load and to start its service worker. */
const SHELL_MS = 20_000

/** One file of a site: its bytes when asked for, and what a listing says of it. */
export interface SiteFile extends SiteFileFacts {
  read(): Promise<ArrayBuffer>
}
/** The files a site has, each under its path in the site, and the path it opens at. */
export interface SiteIndex {
  entry: string
  files: Map<string, SiteFile>
}

/** A path as an address: each segment encoded, so any file name survives as one. */
const address = (path: string) => path.split('/').map(encodeURIComponent).join('/')

/** One shell's connection: it lives as long as its frame, through remounts and maximize. */
export interface SiteSession {
  state: ShallowRef<SiteState>
  /** Where the site is now, once its shell has said; undefined until then. */
  location: ShallowRef<SitePreviewLocationMessage | undefined>
  update(asset: AssetView, entry: string | undefined): void
  /** Loads the shell again, as after a failure. */
  retry(): void
  /** Move the site's own history, as a browser's Back and Forward do. */
  back(): void
  forward(): void
  reload(): void
  dispose(): void
}

/**
 * Connects the shell in `frame` to the site `read` gives of the Asset, read again for each version.
 * The shell announces each load of itself on `events` (the page's window).
 */
export function connectSite(
  frame: Pick<HTMLIFrameElement, 'contentWindow' | 'src'>,
  origin: string,
  first: { asset: AssetView; entry?: string; title: string },
  read: (asset: AssetView) => Promise<SiteIndex>,
  events: Pick<EventTarget, 'addEventListener' | 'removeEventListener'> = window,
): SiteSession {
  const state = shallowRef<SiteState>({ status: 'loading' })
  const location = shallowRef<SitePreviewLocationMessage | undefined>()
  let asset = first.asset,
    entry = first.entry,
    port: MessagePort | undefined,
    site: Promise<SiteIndex> | undefined,
    timer: ReturnType<typeof setTimeout> | undefined,
    loads = 0
  // Read once per version of the Asset; a failed read is tried again by the next request.
  const index = () =>
    (site ??= read(asset).catch((error) => {
      site = undefined
      throw error
    }))
  const fail = (reason: SiteFailure, detail?: string) => {
    clearTimeout(timer)
    state.value = { status: 'failed', reason, ...(detail ? { detail } : {}) }
  }
  const load = () => {
    state.value = { status: 'loading' }
    location.value = undefined
    clearTimeout(timer)
    timer = setTimeout(() => fail('timeout'), SHELL_MS)
  }
  load()
  const send = (message: SitePreviewPageMessage, transfer: Transferable[] = []) =>
    port?.postMessage(message, transfer)

  async function answer(id: number, path: string, dirView: boolean) {
    let reply: SitePreviewAnswer
    try {
      const { files } = await index()
      const found = resolveSitePath(path, files, dirView)
      if (!found) reply = { status: 404 }
      else if ('redirect' in found) reply = { status: 302, location: found.redirect }
      else if ('listing' in found)
        reply = { status: 200, listing: siteListing(files, found.listing) }
      else {
        const body = await files.get(found.path)!.read()
        reply = { status: 200, contentType: siteContentType(found.path), body }
      }
    } catch {
      reply = { status: 503 }
    }
    send({ type: 'response', id, ...reply }, reply.body ? [reply.body] : [])
  }
  function receive({ data }: MessageEvent) {
    const message = data as SitePreviewShellMessage
    if (message?.type === 'ready') {
      clearTimeout(timer)
      state.value = { status: 'ready' }
    } else if (message?.type === 'blocked')
      fail('blocked', typeof message.reason === 'string' ? message.reason.slice(0, 300) : '')
    else if (message?.type === 'location') {
      if (typeof message.path === 'string')
        location.value = {
          type: 'location',
          path: message.path.slice(0, 2048),
          canBack: message.canBack === true,
          canForward: message.canForward === true,
        }
    } else if (
      message?.type === 'fetch' &&
      Number.isSafeInteger(message.id) &&
      typeof message.path === 'string'
    )
      void answer(message.id, message.path, message.dirView === true)
  }
  // Only this frame's shell, on its own origin, gets a port. A frame that loads again gets a new one,
  // and only the latest load is answered, so a reload during the first read keeps its port.
  async function ready(event: Event) {
    const { source, origin: sender, data } = event as MessageEvent
    if (
      source !== frame.contentWindow ||
      sender !== origin ||
      (data as SitePreviewReady | undefined)?.type !== 'canvas-site:ready'
    )
      return
    const current = ++loads
    let start: string
    try {
      start = entry ?? (await index()).entry
    } catch (error) {
      if (current === loads) fail(error instanceof SiteArchiveError ? error.reason : 'unreadable')
      return
    }
    if (current !== loads) return
    port?.close()
    const channel = new MessageChannel()
    port = channel.port1
    port.onmessage = receive
    frame.contentWindow?.postMessage(
      {
        type: 'canvas-site:init',
        entry: address(start),
        title: first.title,
      } satisfies SitePreviewInit,
      origin,
      [channel.port2],
    )
  }
  events.addEventListener('message', ready)
  return {
    state,
    location,
    update(next, page) {
      if (next.updatedAt !== asset.updatedAt) {
        asset = next
        site = undefined
        if (page === entry) send({ type: 'reload' })
      }
      if (page !== entry)
        void index()
          .then((read) => send({ type: 'open', entry: address(page ?? read.entry) }))
          .catch(() => {})
      entry = page
    },
    retry() {
      load()
      site = undefined
      // Setting the address again loads the frame again.
      frame.src = frame.src
    },
    back: () => send({ type: 'back' }),
    forward: () => send({ type: 'forward' }),
    reload: () => send({ type: 'reload' }),
    dispose() {
      clearTimeout(timer)
      events.removeEventListener('message', ready)
      port?.close()
    },
  }
}
