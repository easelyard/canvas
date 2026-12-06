// The preview origin's shell. It holds nothing of its own: the Canvas page that embeds it hands it a
// port, its service worker sends each request of the site here, and the shell passes it to that
// page, which answers from the Asset. The site itself runs in a frame inside the shell, on this
// origin, under the sandbox the page gave the shell.
import {
  sitePreviewFolder,
  type SitePreviewFetch,
  type SitePreviewInit,
  type SitePreviewPageMessage,
  type SitePreviewReady,
  type SitePreviewShellMessage,
} from '../shared/site-preview'
import { originAllowed } from './ancestors'

declare const __CANVAS_PREVIEW_ANCESTORS__: string[]

/** How long the browser may take to start the service worker before the preview gives up. */
const WORKER_MS = 10_000
const embedder = window.parent
let port: MessagePort | undefined
let connected = false
let site: HTMLIFrameElement | undefined
/** The page asked for last, shown once the service worker runs. */
let wanted = ''
let next = 0
const pending = new Map<number, MessagePort>()

const send = (message: SitePreviewShellMessage) => port?.postMessage(message)

// Only a Canvas page allowed to embed this origin, and only the one that embeds this shell, may
// connect, once. The shell does nothing when opened on its own.
if (embedder !== window) {
  window.addEventListener('message', (event) => {
    const data = event.data as SitePreviewInit | undefined
    if (
      port ||
      event.source !== embedder ||
      !originAllowed(event.origin, __CANVAS_PREVIEW_ANCESTORS__) ||
      data?.type !== 'canvas-site:init' ||
      typeof data.entry !== 'string' ||
      typeof data.title !== 'string' ||
      !event.ports[0]
    )
      return
    port = event.ports[0]
    port.onmessage = ({ data }) => receive(data as SitePreviewPageMessage)
    wanted = data.entry
    void start(data.title)
  })
  navigator.serviceWorker?.addEventListener('message', forward)
  navigator.serviceWorker?.startMessages()
  // Nothing in this message is private; the page answers only a shell it embeds itself.
  embedder.postMessage({ type: 'canvas-site:ready' } satisfies SitePreviewReady, '*')
}

async function start(title: string) {
  try {
    if (!navigator.serviceWorker) throw new Error('Service workers are unavailable')
    await navigator.serviceWorker.register(`${sitePreviewFolder}sw.js`, {
      scope: '/',
      updateViaCache: 'none',
    })
    await Promise.race([
      navigator.serviceWorker.ready,
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error('The service worker did not start')), WORKER_MS),
      ),
    ])
  } catch (error) {
    send({
      type: 'blocked',
      reason: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
    })
    return
  }
  connected = true
  send({ type: 'ready' })
  site = document.createElement('iframe')
  site.title = title
  site.addEventListener('load', () => {
    const view = site?.contentWindow
    if (view) {
      watch(view)
      report(view)
    }
  })
  document.body.append(site)
  show(wanted)
}

/** Where the site is now, and whether its own history can move. */
function report(view: Window) {
  try {
    const url = view.location
    // The first load is the blank document the frame was made with, not the site.
    if (url.origin !== location.origin) return
    const params = new URLSearchParams(url.search)
    // The preview asks for a folder's listing with this query; it is not part of the site.
    params.delete('force_dir_view')
    const query = params.toString()
    const search = query ? `?${query}` : ''
    send({
      type: 'location',
      path: `${url.pathname}${search}${url.hash}`,
      canBack: navigation(view)?.canGoBack ?? view.history.length > 1,
      canForward: navigation(view)?.canGoForward ?? false,
    })
  } catch {
    /* The site left its own origin: its address is not the preview's to read. */
  }
}

interface NavigationLike {
  canGoBack: boolean
  canGoForward: boolean
  addEventListener(type: string, listener: () => void): void
}
const navigation = (view: Window) => (view as Window & { navigation?: NavigationLike }).navigation
const watched = new WeakSet<Window>()

/** A site document's own history changes, from a link, a push, or Back/Forward. */
function watch(view: Window) {
  if (watched.has(view)) return
  watched.add(view)
  view.addEventListener('popstate', () => report(view))
  view.addEventListener('hashchange', () => report(view))
  navigation(view)?.addEventListener('currententrychange', () => report(view))
}

/** Opens a path of the site, or keeps it for when the site starts; anything else is ignored. */
function show(entry: string) {
  const url = new URL(entry, location.origin)
  if (url.origin !== location.origin || url.pathname.startsWith(sitePreviewFolder)) return
  wanted = entry
  const view = site?.contentWindow
  if (!site) return
  // Canvas asked for this page: replace what the site shows instead of stacking it, so the tab's
  // own Back keeps walking the person's history and the toolbar's history keeps the site's.
  try {
    view?.location.replace(url.href)
  } catch {
    site.src = url.href
  }
}

/** A request from the service worker: to the page once connected, else passed on at once. */
function forward(event: MessageEvent) {
  const reply = event.ports[0],
    data = event.data as SitePreviewFetch | undefined
  if (!reply || data?.type !== 'canvas-site:fetch') return
  if (!connected) return reply.postMessage(null)
  const id = ++next
  pending.set(id, reply)
  send({ type: 'fetch', id, path: data.path, dirView: data.dirView === true })
}

function receive(data: SitePreviewPageMessage) {
  if (data.type === 'open') return show(data.entry)
  if (data.type === 'reload') return site?.contentWindow?.location.reload()
  if (data.type === 'back') return site?.contentWindow?.history.back()
  if (data.type === 'forward') return site?.contentWindow?.history.forward()
  const reply = pending.get(data.id)
  if (!reply) return
  pending.delete(data.id)
  const { status, contentType, location, body, listing } = data
  reply.postMessage({ status, contentType, location, body, listing }, body ? [body] : [])
}
