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
  document.body.append(site)
  show(wanted)
}

/** Opens a path of the site, or keeps it for when the site starts; anything else is ignored. */
function show(entry: string) {
  const url = new URL(entry, location.origin)
  if (url.origin !== location.origin || url.pathname.startsWith(sitePreviewFolder)) return
  wanted = entry
  if (site) site.src = url.href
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
  const reply = pending.get(data.id)
  if (!reply) return
  pending.delete(data.id)
  const { status, contentType, location, body, listing } = data
  reply.postMessage({ status, contentType, location, body, listing }, body ? [body] : [])
}
