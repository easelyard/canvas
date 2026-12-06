// The page's side of one site preview: the boot page in a frame announces itself, gets a port, and
// is handed the site's manifest and — when the version it keeps differs — the ZIP itself. What the
// site asks for afterwards its own service worker answers from that ZIP, so Canvas only ever says
// which Asset to show and where the site is.
import { shallowRef, type ShallowRef } from 'vue'
import type { AssetView } from '../../../../shared/assets'
import type {
  SitePreviewBootMessage,
  SitePreviewInit,
  SitePreviewLocationMessage,
  SitePreviewManifest,
  SitePreviewPending,
  SitePreviewReady,
} from '../../../../shared/site-preview'
import { SiteArchiveError } from '../../utils/files/site-preview'

export type SiteFailure = 'blocked' | 'timeout' | 'large' | 'unreadable' | 'empty'
export type SiteState =
  { status: 'loading' | 'ready' } | { status: 'failed'; reason: SiteFailure; detail?: string }

/** How long the boot page may take to accept the site before the preview gives up. */
const START_MS = 20_000
/** How long one chunk may go unanswered: a page that stopped taking them will take no more. */
const ACK_MS = 30_000

/** An Asset's site as the boot page takes it: what it holds, and how to read its ZIP. */
export interface SitePayload {
  manifest: Omit<SitePreviewManifest, 'complete'>
  /** The ZIP's bytes, and its exact length when the response knows it. */
  open(): Promise<{ body: ReadableStream<Uint8Array> | null; size?: number }>
}

/** One boot page's connection: it lives as long as its frame, through remounts and maximize. */
export interface SiteSession {
  state: ShallowRef<SiteState>
  /** Where the site is now, once its boot page has said; undefined until then. */
  location: ShallowRef<SitePreviewLocationMessage | undefined>
  update(asset: AssetView, entry: string | undefined): void
  /** Loads the boot page again, as after a failure. */
  retry(): void
  /** Move the site's own history, as a browser's Back and Forward do. */
  back(): void
  forward(): void
  reload(): void
  dispose(): void
}

/** A path as an address: each segment encoded, so any file name survives as one. */
const address = (path: string) => path.split('/').map(encodeURIComponent).join('/')

const reasonOf = (error: unknown): SiteFailure =>
  error instanceof SiteArchiveError ? error.reason : 'unreadable'
const detailOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

/**
 * Connects the boot page in `frame` to the site `prepare` makes of the Asset, made again for each
 * version. The boot page announces each load of itself on `events` (the page's window).
 */
export function connectSite(
  frame: Pick<HTMLIFrameElement, 'contentWindow' | 'src'>,
  origin: string,
  first: { asset: AssetView; entry?: string },
  prepare: (asset: AssetView) => Promise<SitePayload>,
  events: Pick<EventTarget, 'addEventListener' | 'removeEventListener'> = window,
): SiteSession {
  const state = shallowRef<SiteState>({ status: 'loading' })
  const location = shallowRef<SitePreviewLocationMessage | undefined>()
  let asset = first.asset,
    entry = first.entry,
    port: MessagePort | undefined,
    payload: Promise<SitePayload> | undefined,
    opened: SitePayload | undefined,
    timer: ReturnType<typeof setTimeout> | undefined,
    loads = 0,
    sending = false
  /** The chunk the boot page has yet to take, which is the next one only once it settles. */
  let taken: { done(): void; lost(reason: Error): void } | undefined
  const settle = (reason?: string) => {
    if (!taken) return
    clearTimeout(ackTimer)
    ackTimer = undefined
    const { done, lost } = taken
    taken = undefined
    if (reason) lost(new Error(reason))
    else done()
  }
  let ackTimer: ReturnType<typeof setTimeout> | undefined
  // Made once per version of the Asset; a failed read is tried again by the next request.
  const read = () =>
    (payload ??= prepare(asset).catch((error) => {
      payload = undefined
      throw error
    }))
  const fail = (reason: SiteFailure, detail?: string) => {
    settle(reason)
    clearTimeout(timer)
    state.value = { status: 'failed', reason, ...(detail ? { detail } : {}) }
  }
  const load = () => {
    state.value = { status: 'loading' }
    location.value = undefined
    clearTimeout(timer)
    timer = setTimeout(() => fail('timeout'), START_MS)
  }
  load()

  /** Sends the ZIP the boot page asked for: its length, its bytes one by one, and their end. */
  async function transfer() {
    if (sending || !opened) return
    sending = true
    clearTimeout(timer)
    const channel = port
    try {
      const { body, size } = await opened.open()
      if (!body) throw new Error('The site has no bytes')
      if (size) channel?.postMessage({ type: 'canvas-site:size', total: size })
      const reader = body.getReader()
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        if (!value?.byteLength) continue
        if (channel !== port) return void reader.cancel()
        // The chunk's own buffer when it is the whole of it, else a copy no other view shares.
        const chunk =
          value.byteOffset === 0 && value.byteLength === value.buffer.byteLength
            ? (value.buffer as ArrayBuffer)
            : (value.slice().buffer as ArrayBuffer)
        // The next chunk goes only once this one is taken, so the origin's cache is never fed faster
        // than it drains and a page that stopped taking them is noticed instead of fed for ever.
        const ack = new Promise<void>((resolve, reject) => {
          taken = { done: resolve, lost: reject }
          ackTimer = setTimeout(() => settle('The preview origin did not take the chunk'), ACK_MS)
        })
        channel!.postMessage({ type: 'canvas-site:chunk', body: chunk }, [chunk])
        await ack
      }
      channel?.postMessage({ type: 'canvas-site:end' })
    } catch (error) {
      // A page that loaded again has a port of its own; this transfer is no longer its own.
      if (channel !== port) return
      channel?.postMessage({ type: 'canvas-site:abort' })
      if (state.value.status !== 'failed') fail('unreadable', detailOf(error))
    } finally {
      if (channel === port) sending = false
    }
  }

  function receive({ data }: MessageEvent) {
    const message = data as SitePreviewBootMessage
    if (message?.type === 'transfer') void transfer()
    else if (message?.type === 'canvas-site:ack') settle()
    else if (message?.type === 'showing') {
      clearTimeout(timer)
      state.value = { status: 'ready' }
    } else if (message?.type === 'failed')
      fail('blocked', typeof message.reason === 'string' ? message.reason.slice(0, 300) : '')
    else if (message?.type === 'location' && typeof message.path === 'string')
      location.value = {
        type: 'location',
        path: message.path.slice(0, 2048),
        canBack: message.canBack === true,
        canForward: message.canForward === true,
      }
  }

  // Only this frame's boot page, on its own origin, gets a port. A frame that loads again gets a new
  // one, and only the latest load is answered, so a reload during the first read keeps its port.
  async function ready(event: Event) {
    const { source, origin: sender, data } = event as MessageEvent
    if (
      source !== frame.contentWindow ||
      sender !== origin ||
      (data as SitePreviewReady | undefined)?.type !== 'canvas-site:ready'
    )
      return
    // Answers at once: the page knows Canvas has it while the site it will be handed is prepared.
    frame.contentWindow?.postMessage(
      { type: 'canvas-site:pending' } satisfies SitePreviewPending,
      origin,
    )
    const current = ++loads
    load()
    let site: SitePayload
    try {
      site = await read()
    } catch (error) {
      if (current === loads) fail(reasonOf(error), detailOf(error))
      return
    }
    if (current !== loads) return
    // A transfer the page before this one was taking stops waiting for it.
    settle('The preview loaded again')
    port?.close()
    const channel = new MessageChannel()
    port = channel.port1
    port.onmessage = receive
    opened = site
    sending = false
    frame.contentWindow?.postMessage(
      { type: 'canvas-site:init', manifest: site.manifest } satisfies SitePreviewInit,
      origin,
      [channel.port2],
    )
  }
  events.addEventListener('message', ready)
  return {
    state,
    location,
    update(next, page) {
      const channel = port
      if (next.updatedAt !== asset.updatedAt) {
        asset = next
        payload = undefined
        opened = undefined
        if (channel)
          void read().then(
            (site) => {
              if (channel !== port) return
              // The ZIP the boot page asks for next is this version's.
              opened = site
              channel.postMessage({ type: 'update', manifest: site.manifest })
            },
            (error) => channel === port && fail(reasonOf(error), detailOf(error)),
          )
      }
      if (page !== entry && channel) {
        if (page === undefined)
          // Back to the page the site opens at, which only a read knows.
          void read().then(
            (site) =>
              channel === port &&
              channel.postMessage({ type: 'open', entry: address(site.manifest.entry) }),
            () => {},
          )
        else channel.postMessage({ type: 'open', entry: address(page) })
      }
      entry = page
    },
    retry() {
      load()
      payload = undefined
      opened = undefined
      // Setting the address again loads the frame again.
      frame.src = frame.src
    },
    back: () => port?.postMessage({ type: 'back' }),
    forward: () => port?.postMessage({ type: 'forward' }),
    reload: () => port?.postMessage({ type: 'reload' }),
    dispose() {
      clearTimeout(timer)
      settle('The preview was closed')
      events.removeEventListener('message', ready)
      port?.close()
      port = undefined
    },
  }
}
