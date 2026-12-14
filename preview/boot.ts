// The preview origin's boot page. Canvas opens it first for every load: it compares the Asset's
// version with the site this origin keeps, receives the ZIP when they differ (or on the first
// load), stores it, and only then starts the site. Opened on its own — a link, a new tab, or a route
// the worker had no site for — it starts the stored site, or says there is none to start. The site
// itself runs in a frame inside this page while Canvas is showing it, so the page it runs on is
// this origin's and its address and history can be read; with Canvas closed the site is served on
// its own by the worker, with no page of ours in front of it.
import {
  forceDirView,
  sitePreviewBoot,
  sitePreviewCache,
  sitePreviewFolder,
  sitePreviewManifestKey,
  sitePreviewStored,
  sitePreviewZipKey,
  sitePathOf,
  siteUrl,
  type SitePreviewBootCommand,
  type SitePreviewBootMessage,
  type SitePreviewInit,
  type SitePreviewManifest,
  type SitePreviewPending,
  type SitePreviewReady,
} from '../shared/site-preview.ts'
import { originAllowed } from './ancestors.ts'

declare const __CANVAS_PREVIEW_ANCESTORS__: string[]

const embedder = window.parent
/** Canvas opens this page for an Asset; any other address is a route the worker sent here. */
const connectable = location.pathname === sitePreviewBoot
/** How long the browser may take to start the service worker before the preview gives up. */
const WORKER_MS = 10_000

const worker = startWorker()

const root = document.createElement('div')
root.className = 'boot'
const bar = document.createElement('div')
bar.className = 'boot-bar'
const fill = document.createElement('i')
bar.append(fill)
const line = document.createElement('p')
line.className = 'boot-words'
root.append(bar, line)

/** The ZIP's progress, as the bar under the site's place. */
function progress() {
  mount()
  bar.hidden = false
  line.textContent = ''
  fill.style.width = total > 0 ? `${Math.min(100, (received / total) * 100)}%` : ''
}

function words(text: string) {
  mount()
  bar.hidden = true
  line.textContent = text
}

function mount() {
  if (!root.isConnected) document.body.append(root)
}

const embedded = embedder !== window
/** Canvas's own tab for this site, when it opened one: it hands the ZIP, then the site is the page. */
const opener = embedded ? undefined : (window.opener as Window | null)
/** Whether Canvas answered this page; a page it never answers is not Canvas's to wait for. */
let answered = false

if (embedded) {
  window.addEventListener('message', connect)
  // Nothing in this message is private; the page answers only a boot page it embeds itself.
  embedder.postMessage({ type: 'canvas-site:ready' } satisfies SitePreviewReady, '*')
} else if (connectable && opener) {
  // A tab Canvas opened for this site: Canvas hands it the ZIP, and the site replaces this page.
  window.addEventListener('message', connect)
  opener.postMessage({ type: 'canvas-site:ready' } satisfies SitePreviewReady, '*')
  // Canvas answers as soon as it starts preparing; a page that never answers — closed, reloaded, or
  // opened by something else — leaves the site this origin already keeps, if it keeps one.
  setTimeout(async () => {
    if (!port && !answered) await storedSite()
  }, 3000)
  // Canvas's tab closing ends its answer: the site this origin keeps is what there is.
  const closed = setInterval(() => {
    if (!opener.closed) return
    clearInterval(closed)
    if (!port) void storedSite()
  }, 1000)
} else if (connectable) {
  // The boot page opened on its own shows the site this origin keeps, if it keeps one.
  void Promise.all([worker, stored()]).then(async ([error, manifest]) => {
    if (error) return words(error.message)
    if (!manifest) return words('Open this site from Canvas.')
    await controlling()
    leave(siteUrl(manifest.entry, location.origin)?.href ?? '/')
  })
} else {
  // A route the worker could not answer: once it can, reloading through it serves the route.
  void Promise.all([worker, stored()]).then(async ([error, manifest]) => {
    if (error) return words(error.message)
    if (!manifest) return words('Open this site from Canvas.')
    await controlling()
    location.reload()
  })
}

let port: MessagePort | undefined
/** The manifest the transfer under way will be stored under. */
let current: Omit<SitePreviewManifest, 'complete'> | undefined
/** Whether the site, once stored, is reloaded where it is instead of opened at its entry. */
let reloading = false
let site: HTMLIFrameElement | undefined
let sink: ReadableStreamDefaultController<Uint8Array> | undefined
let writing: Promise<void> | undefined
let received = 0
let total = 0
/** The version asked for while a transfer ran. */
let queued: { manifest: Omit<SitePreviewManifest, 'complete'>; reload: boolean } | undefined

const send = (message: SitePreviewBootMessage) => port?.postMessage(message)

/** Canvas's one handshake: the page that embeds this one, or the page that opened its tab. */
function connect(event: MessageEvent) {
  // Nothing in this message is private; the page answers only a boot page it embeds itself.
  const expected = embedded ? embedder : opener
  if (
    !expected ||
    event.source !== expected ||
    !originAllowed(event.origin, __CANVAS_PREVIEW_ANCESTORS__)
  )
    return
  const init = event.data as SitePreviewInit | SitePreviewPending | undefined
  // Canvas has this page and is preparing the site; it asks for the ZIP when it has it.
  if (init?.type === 'canvas-site:pending') {
    answered = true
    return
  }
  if (port || init?.type !== 'canvas-site:init' || !event.ports[0]) return
  port = event.ports[0]
  port.onmessage = ({ data }) => receive(data as SitePreviewBootCommand)
  void begin(init.manifest, false)
}

/** Keeps the site the version asks for, then shows it: the stored one, or the ZIP that arrives. */
async function begin(manifest: Omit<SitePreviewManifest, 'complete'>, reload: boolean) {
  // One transfer at a time: a version asked for meanwhile waits for the one arriving.
  if (sink) {
    queued = { manifest, reload }
    return
  }
  current = manifest
  reloading = reload
  document.title = manifest.title
  const error = await worker
  if (error) return fail(error.message)
  const cached = await stored()
  if (cached?.version === manifest.version) return show(cached, reload)
  try {
    const cache = await caches.open(sitePreviewCache)
    // Nothing of the old site is served while the new ZIP arrives; the new manifest comes last.
    await cache.delete(sitePreviewManifestKey)
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        sink = controller
      },
    })
    writing = cache.put(
      sitePreviewZipKey,
      new Response(stream, { headers: { 'Content-Type': 'application/zip' } }),
    )
    writing.catch((reason) => fail(describe(reason)))
    received = 0
    total = manifest.total
    progress()
    send({ type: 'transfer' })
  } catch (reason) {
    fail(describe(reason))
  }
}

function receive(command: SitePreviewBootCommand) {
  if (command.type === 'canvas-site:size') {
    total = command.total
    return progress()
  }
  if (command.type === 'canvas-site:chunk') return write(command.body)
  if (command.type === 'canvas-site:end') return void finish()
  if (command.type === 'canvas-site:abort') return abort()
  if (command.type === 'update') return void begin(command.manifest, true)
  if (command.type === 'open') return navigate(command.entry)
  if (command.type === 'reload') return site?.contentWindow?.location.reload()
  if (command.type === 'back') return site?.contentWindow?.history.back()
  if (command.type === 'forward') return site?.contentWindow?.history.forward()
}

function write(body: ArrayBuffer) {
  if (!sink) return
  try {
    sink.enqueue(new Uint8Array(body))
    received += body.byteLength
    progress()
    // One chunk in flight: Canvas sends the next only after its predecessor is taken.
    send({ type: 'canvas-site:ack' })
  } catch {
    // The transfer was aborted; its end will not come.
    sink = undefined
  }
}

/** The ZIP is whole: keep it, tell the worker, and start the site from it. */
async function finish() {
  if (!sink) return
  try {
    sink.close()
  } catch {
    return
  }
  sink = undefined
  try {
    await writing
    const manifest: SitePreviewManifest = { ...current!, complete: true }
    const cache = await caches.open(sitePreviewCache)
    await cache.put(
      sitePreviewManifestKey,
      new Response(JSON.stringify(manifest), { headers: { 'Content-Type': 'application/json' } }),
    )
    await controlling()
    // After a hard reload this page has no controller, but the registration has the worker.
    const registration = await navigator.serviceWorker.ready
    const active = registration.active ?? navigator.serviceWorker.controller
    active?.postMessage({ type: sitePreviewStored })
    const next = queued
    queued = undefined
    if (next) void begin(next.manifest, next.reload)
    else show(manifest, reloading)
  } catch (reason) {
    fail(describe(reason))
  }
}

function abort() {
  try {
    sink?.error(new Error('The transfer was aborted'))
  } catch {
    // It was already closed.
  }
  sink = undefined
  fail('The site could not be read')
  const next = queued
  queued = undefined
  if (next) void begin(next.manifest, next.reload)
}

function fail(reason: string) {
  send({ type: 'failed', reason: reason.slice(0, 300) })
  words(reason)
}

/** Leaves this page for the site: from here the tab is the site's, with no opener to steer it. */
function leave(href: string) {
  window.opener = null
  location.replace(href)
}

/** Shows the stored site — in its frame, or again at the page it was on — and says that it does. */
function show(manifest: SitePreviewManifest, reload: boolean) {
  document.title = manifest.title
  if (!embedded) {
    // The tab opened for the site is the site: its worker serves the page from here on.
    leave(siteUrl(manifest.entry, location.origin)?.href ?? '/')
    return
  }
  if (!site) {
    site = document.createElement('iframe')
    site.className = 'site'
    site.title = manifest.title
    site.addEventListener('load', () => {
      const view = site?.contentWindow
      if (!view) return
      watch(view)
      report(view)
    })
    document.body.replaceChildren(site)
    navigate(manifest.entry)
  } else if (reload) site.contentWindow?.location.reload()
  else navigate(manifest.entry)
  // What Canvas waits for: the site is the page now, and only its own history will move it.
  send({ type: 'showing' })
}

/** Opens a path of the site; anything outside it is ignored. */
function navigate(entry: string) {
  const url = siteUrl(entry, location.origin)
  if (!site || !url || url.pathname.startsWith(sitePreviewFolder)) return
  // A path of the site's files, encoded once into an address (siteUrl).
  if (!site.src) site.src = url.href
  // Canvas asked for this page: replace what the site shows instead of stacking it, so the tab's
  // own Back keeps walking the person's history and the toolbar's history keeps the site's.
  else
    try {
      site.contentWindow?.location.replace(url.href)
    } catch {
      site.src = url.href
    }
}

/** Where the site is now, and whether its own history can move. */
function report(view: Window) {
  try {
    const url = view.location
    // The first load is the blank document the frame was made with, not the site.
    if (url.origin !== location.origin) return
    const params = new URLSearchParams(url.search)
    // The preview asks for a folder's listing with this query; it is not part of the site.
    params.delete(forceDirView)
    const query = params.toString()
    const search = query ? `?${query}` : ''
    send({
      type: 'location',
      // Shown as the files are named, as a browser's address bar shows a path.
      path: `${sitePathOf(url.pathname)}${search}${url.hash}`,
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

/** What this origin keeps of the site, when it holds a whole one. */
async function stored(): Promise<SitePreviewManifest | undefined> {
  try {
    const cache = await caches.open(sitePreviewCache)
    const response = await cache.match(sitePreviewManifestKey)
    const manifest = response ? ((await response.json()) as SitePreviewManifest) : undefined
    return manifest?.complete ? manifest : undefined
  } catch {
    return undefined
  }
}

/** The site this origin keeps, if it keeps one: this page gives way to it. */
async function storedSite() {
  const manifest = await stored()
  // Canvas answered meanwhile: its site is the one to show.
  if (port) return
  if (!manifest) return words('Open this site from Canvas.')
  await controlling()
  leave(siteUrl(manifest.entry, location.origin)?.href ?? '/')
}

/** The service worker once it is installed and in charge, or why it is not. */
function startWorker(): Promise<Error | undefined> {
  if (!navigator.serviceWorker) return Promise.resolve(new Error('Service workers are unavailable'))
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('The service worker did not start')), WORKER_MS)
  })
  return Promise.race([
    navigator.serviceWorker
      .register(`${sitePreviewFolder}sw.js`, { scope: '/', updateViaCache: 'none' })
      .then(() => navigator.serviceWorker.ready),
    late,
  ]).then(
    () => (clearTimeout(timer), undefined),
    (error) => (
      clearTimeout(timer),
      new Error(error instanceof Error ? error.message : String(error))
    ),
  )
}
/** Waits for the worker to take this page, so a reload of it is answered by the worker. */
function controlling(): Promise<void> {
  const container = navigator.serviceWorker
  if (!container || container.controller) return Promise.resolve()
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer)
      container.removeEventListener('controllerchange', done)
      resolve()
    }
    const timer = setTimeout(done, 3000)
    container.addEventListener('controllerchange', done)
  })
}

function describe(reason: unknown) {
  return reason instanceof Error ? reason.message : String(reason)
}
