/// <reference lib="webworker" />
// The preview origin's service worker: every request of a previewed site goes to the shell that
// embeds it, which asks the Canvas page holding the site's bytes. Only the origin's own folder
// (`/__canvas__/`) reaches the network. A Markdown document opened as a page becomes the Markdown
// page, which renders it.
import {
  sitePreviewFolder,
  sitePreviewShell,
  type SitePreviewAnswer,
  type SitePreviewFetch,
} from '../shared/site-preview'
import { ShellRoutes } from './shell-routes'

declare const self: ServiceWorkerGlobalScope

/** The page fetches what a request needs from its Canvas server; this bounds a lost answer. */
const ANSWER_MS = 60_000
const routes = new ShellRoutes()

self.addEventListener('install', () => void self.skipWaiting())
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()))
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url)
  if (url.origin !== self.location.origin || url.pathname.startsWith(sitePreviewFolder)) return
  event.respondWith(serve(event, url))
})

async function serve(event: FetchEvent, url: URL): Promise<Response> {
  const { request } = event
  if (request.method !== 'GET' && request.method !== 'HEAD') return text(405, 'Method Not Allowed')
  const clients = await self.clients.matchAll({ type: 'all', includeUncontrolled: true })
  routes.prune(new Set(clients.map((client) => client.id)))
  const shells = clients.filter(
    (client) => client.type === 'window' && new URL(client.url).pathname === sitePreviewShell,
  )
  for (const id of routes.candidates(
    event.clientId,
    shells.map((shell) => shell.id),
  )) {
    const answer = await ask(
      shells.find((shell) => shell.id === id)!,
      url.pathname,
    )
    // A shell that is not connected yet passes the request on.
    if (!answer) continue
    routes.bind(event.resultingClientId || event.clientId, id)
    return respond(request, url, answer)
  }
  return text(503, 'This preview is not open in Canvas.')
}

function ask(shell: Client, path: string): Promise<SitePreviewAnswer | null> {
  const channel = new MessageChannel()
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ status: 504 }), ANSWER_MS)
    channel.port1.onmessage = ({ data }) => {
      clearTimeout(timer)
      channel.port1.close()
      resolve(data as SitePreviewAnswer | null)
    }
    shell.postMessage({ type: 'canvas-site:fetch', path } satisfies SitePreviewFetch, [
      channel.port2,
    ])
  })
}

function respond(request: Request, url: URL, answer: SitePreviewAnswer): Response {
  if (answer.location) return Response.redirect(new URL(answer.location, url).href, answer.status)
  if (answer.status !== 200)
    return text(answer.status, answer.status === 404 ? 'Not Found' : 'Unavailable')
  if (request.mode === 'navigate' && answer.contentType?.startsWith('text/markdown'))
    return markdownPage(answer.body, url)
  return new Response(request.method === 'HEAD' ? null : answer.body, {
    headers: {
      'Content-Type': answer.contentType || 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
    },
  })
}

/** The Markdown page: its source travels in the page as JSON, which no `<` can end early. */
function markdownPage(body: ArrayBuffer | undefined, url: URL): Response {
  const source = JSON.stringify(new TextDecoder().decode(body)).replace(/</gu, '\\u003c')
  let name = url.pathname.slice(url.pathname.lastIndexOf('/') + 1)
  try {
    name = decodeURIComponent(name)
  } catch {
    // The address names the file as it is.
  }
  const title = name.replace(/[&<>"]/gu, (char) => `&#${char.charCodeAt(0)};`)
  return new Response(
    `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark"><title>${title}</title><link rel="stylesheet" href="${sitePreviewFolder}markdown.css"><script type="module" src="${sitePreviewFolder}markdown.js"></script></head><body><script type="application/json" id="canvas-markdown">${source}</script></body></html>`,
    { headers: { 'Content-Type': 'text/html; charset=utf-8' } },
  )
}

function text(status: number, body: string): Response {
  return new Response(body, {
    status,
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  })
}
