/// <reference lib="webworker" />
// The preview origin's service worker: a site is one ZIP this origin keeps, and every request of it
// is answered from that ZIP — a file, inflated as it is asked for, a folder's page or listing, the
// Markdown page of a document opened as one. A route opened while no site is stored gets the boot
// page instead, which registers this worker and says the site is not here. Only the origin's own
// folder (`/__canvas__/`) reaches the network.
import {
  sitePreviewBoot,
  sitePreviewCache,
  sitePreviewFolder,
  sitePreviewManifestKey,
  sitePreviewStored,
  sitePreviewZipKey,
  type SitePreviewManifest,
} from '../shared/site-preview.ts'
import { forgetSite, siteResponse, type SiteData } from './site.ts'

declare const self: ServiceWorkerGlobalScope
declare const __CANVAS_LISTING_ICONS__: { folder: string; file: string; up: string }

/** What the site is served from, read once and dropped whenever a transfer stores a new one. */
let held: Promise<SiteData | undefined> | undefined

self.addEventListener('install', () => void self.skipWaiting())
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()))
self.addEventListener('message', (event) => {
  if ((event.data as { type?: string } | undefined)?.type !== sitePreviewStored) return
  held = undefined
  forgetSite()
})
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url)
  if (url.origin !== self.location.origin || url.pathname.startsWith(sitePreviewFolder)) return
  event.respondWith(serve(event.request, url))
})

async function serve(request: Request, url: URL): Promise<Response> {
  const data = await site()
  if (data) return siteResponse(data, request, url, __CANVAS_LISTING_ICONS__)
  // No site yet: the page that registers this worker, so the route works once Canvas has sent it.
  return request.mode === 'navigate' ? bootPage() : text(404, 'Not Found')
}

function site(): Promise<SiteData | undefined> {
  return (held ??= load().catch(() => {
    held = undefined
    return undefined
  }))
}

async function load(): Promise<SiteData | undefined> {
  const cache = await caches.open(sitePreviewCache)
  const [manifest, zip] = await Promise.all([
    cache.match(sitePreviewManifestKey),
    cache.match(sitePreviewZipKey),
  ])
  // The manifest is written after the ZIP, so one that is here names a ZIP that is complete.
  if (!manifest || !zip) return undefined
  return {
    manifest: (await manifest.json()) as SitePreviewManifest,
    zip: new Uint8Array(await zip.arrayBuffer()),
  }
}

async function bootPage(): Promise<Response> {
  try {
    const response = await fetch(sitePreviewBoot, { cache: 'no-store' })
    if (!response.ok) throw new Error(String(response.status))
    return new Response(response.body, {
      headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
    })
  } catch {
    return text(503, 'Open this site from Canvas.')
  }
}

function text(status: number, body: string): Response {
  return new Response(body, {
    status,
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  })
}
