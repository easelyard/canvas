// What the preview origin answers for a site it holds: a file of the ZIP, a folder's page, its
// listing, or the Markdown page of a document opened as a page. It reads the ZIP by name, so a
// request inflates only the entry it names; what it read is kept for the requests that follow. It is
// pure over the manifest and the ZIP, so the worker that keeps them and a test that reads them
// answer alike.
import { unzipSync } from 'fflate'
import {
  forceDirView,
  sitePreviewFolder,
  type SitePreviewManifest,
  type SitePreviewManifestFile,
} from '../shared/site-preview.ts'
import { formatBytes } from '../web/src/utils/files/bytes.ts'
import {
  resolveSitePath,
  siteContentType,
  siteListing,
} from '../web/src/utils/files/site-preview.ts'
import { listingPage } from './listing.ts'

/** What a site is served from: the manifest Canvas sent, and the ZIP it came in. */
export interface SiteData {
  manifest: SitePreviewManifest
  zip: Uint8Array
}

/** Inline SVG for a folder, a file and the way up, read from the icon set when the origin is built. */
export interface SiteIcons {
  folder: string
  file: string
  up: string
}

/** What has been inflated, by the version it belongs to, so a new ZIP drops all of it. */
const inflated = new Map<string, Uint8Array<ArrayBuffer>>()
let held = 0
const maxHeld = 64 * 1024 * 1024

/** Drops what this origin read of a site: a stored site replaces the one it served. */
export function forgetSite() {
  inflated.clear()
  held = 0
}

/** Each site's files by path, read once: every request of it asks, a listing several times. */
const maps = new WeakMap<SiteData, Map<string, SitePreviewManifestFile>>()

function fileMap(data: SiteData): Map<string, SitePreviewManifestFile> {
  let files = maps.get(data)
  if (!files) {
    files = new Map(data.manifest.files.map((file) => [file.path, file]))
    maps.set(data, files)
  }
  return files
}

/**
 * The answer to one request of the site: a redirect to a folder's slash, a folder's listing, a
 * file's own bytes (a Markdown document as a page when it is opened as one), or nothing the site
 * has.
 */
export function siteResponse(
  data: SiteData,
  request: Pick<Request, 'method' | 'mode' | 'headers'>,
  url: URL,
  icons: SiteIcons,
): Response {
  if (request.method !== 'GET' && request.method !== 'HEAD') return text(405, 'Method Not Allowed')
  const files = fileMap(data)
  const dirView = url.searchParams.get(forceDirView) === '1'
  const found = resolveSitePath(url.pathname, files, dirView)
  if (!found) return text(404, 'Not Found')
  if ('redirect' in found) {
    const target = new URL(found.redirect, url.origin)
    // A folder keeps the query it was asked with; a redirect of its own adds to it.
    for (const [key, value] of url.searchParams)
      if (!target.searchParams.has(key)) target.searchParams.append(key, value)
    return Response.redirect(target.href, 302)
  }
  const head = request.method === 'HEAD'
  if ('listing' in found) {
    const numbers = (value: number) => new Intl.NumberFormat().format(value)
    const dates = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
    const page = listingPage(siteListing(files, found.listing), {
      forced: dirView,
      icons,
      size: (bytes) => formatBytes(bytes, numbers),
      time: (at) => dates.format(at),
    })
    return new Response(head ? null : page, {
      headers: { 'Content-Type': 'text/html; charset=utf-8', 'X-Content-Type-Options': 'nosniff' },
    })
  }
  const file = files.get(found.path)!
  const body = inflate(data.manifest.version, data.zip, file.entry)
  if (!body) return text(500, 'This site cannot be read')
  const type = siteContentType(found.path)
  if (request.mode === 'navigate' && type.startsWith('text/markdown'))
    return markdownPage(body, url)
  return fileResponse(body, type, request.headers.get('Range'), head)
}

/**
 * A file of the site: all of it, or the one range of it a media element asked for so it can seek.
 * Either way it says it takes ranges and names the whole file, so a seek knows its end.
 */
function fileResponse(
  body: Uint8Array<ArrayBuffer>,
  type: string,
  range: string | null,
  head: boolean,
): Response {
  const headers = {
    'Content-Type': type,
    'X-Content-Type-Options': 'nosniff',
    'Accept-Ranges': 'bytes',
  }
  const asked = range === null ? undefined : byteRange(range, body.length)
  if (asked === false)
    return new Response(null, {
      status: 416,
      headers: { ...headers, 'Content-Range': `bytes */${body.length}` },
    })
  if (!asked) return new Response(head ? null : body, { headers })
  return new Response(head ? null : body.subarray(asked.start, asked.end + 1), {
    status: 206,
    headers: { ...headers, 'Content-Range': `bytes ${asked.start}-${asked.end}/${body.length}` },
  })
}

/**
 * The one range `Range: bytes=` asks of a file of `size`, both ends inclusive: nothing (the whole
 * file) for several ranges or one written otherwise, `false` for one nothing of the file answers.
 */
function byteRange(
  range: string,
  size: number,
): { start: number; end: number } | false | undefined {
  const match = /^bytes=(\d*)-(\d*)$/u.exec(range.trim())
  if (!match) return
  const [, first, last] = match as unknown as [string, string, string]
  // Every range of a file this size starts past its end.
  if (size === 0) return false
  // A suffix range names its last bytes: `bytes=-500` is the last 500, or all of a shorter file.
  if (!first) {
    const count = Number(last)
    if (count <= 0) return
    return { start: Math.max(0, size - count), end: size - 1 }
  }
  const start = Number(first)
  if (start >= size) return false
  if (!last) return { start, end: size - 1 }
  const end = Math.min(Number(last), size - 1)
  // A range that ends before it starts is invalid, and an invalid range asks for nothing special.
  return end < start ? undefined : { start, end }
}

/** One entry of the ZIP, inflated when it is first asked for; the rest of it stays compressed. */
function inflate(
  version: string,
  zip: Uint8Array,
  entry: string,
): Uint8Array<ArrayBuffer> | undefined {
  const key = `${version}\n${entry}`
  const known = inflated.get(key)
  if (known) {
    // Newest use last, so the oldest goes first when the bound is reached.
    inflated.delete(key)
    inflated.set(key, known)
    return known
  }
  // fflate inflates into an array of its own, which a response takes as it is.
  const bytes = unzipSync(zip, { filter: (file) => file.name === entry })[entry] as
    Uint8Array<ArrayBuffer> | undefined
  if (!bytes) return
  while (held && held + bytes.length > maxHeld) {
    const oldest = inflated.keys().next().value!
    held -= inflated.get(oldest)!.length
    inflated.delete(oldest)
  }
  if (bytes.length <= maxHeld) {
    inflated.set(key, bytes)
    held += bytes.length
  }
  return bytes
}

/** The Markdown page: its connection travels in the page as JSON, which no `<` can end early. */
function markdownPage(body: Uint8Array, url: URL): Response {
  const connection = JSON.stringify(new TextDecoder().decode(body)).replace(/</gu, '\\u003c')
  let name = url.pathname.slice(url.pathname.lastIndexOf('/') + 1)
  try {
    name = decodeURIComponent(name)
  } catch {
    // The address names the file as it is.
  }
  const title = name.replace(/[&<>"]/gu, (char) => `&#${char.charCodeAt(0)};`)
  return new Response(
    `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark"><title>${title}</title><link rel="stylesheet" href="${sitePreviewFolder}markdown.css"><script type="module" src="${sitePreviewFolder}markdown.js"></script></head><body><script type="application/json" id="canvas-markdown">${connection}</script></body></html>`,
    { headers: { 'Content-Type': 'text/html; charset=utf-8' } },
  )
}

function text(status: number, body: string): Response {
  return new Response(body, {
    status,
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  })
}
