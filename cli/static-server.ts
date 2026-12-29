// A loopback static server for `canvas preview`: files under one root, never cached.
import { once } from 'node:events'
import { createReadStream } from 'node:fs'
import { open, readdir, realpath, stat } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { join } from 'node:path'
import { getMimeType } from 'hono/utils/mime'
import { within } from './paths.ts'

/** One URL path segment with every reserved character escaped, as Python's quote(safe=''). */
export const quoteSegment = (value: string) =>
  encodeURIComponent(value).replace(
    /[!'()*]/gu,
    (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase(),
  )

const textual = (type: string) =>
  type.startsWith('text/') ||
  ['application/javascript', 'application/json', 'application/xml', 'image/svg+xml'].includes(type)

/**
 * Without a declared charset browsers fall back to their locale (GBK on Chinese Windows) and
 * mis-decode UTF-8 pages. Declare UTF-8 for text unless the file names its own charset within its
 * first 1024 bytes, which the header would override.
 */
async function contentType(path: string) {
  const type = getMimeType(path)?.split(';')[0] || 'application/octet-stream'
  if (!textual(type)) return type
  await using file = await open(path, 'r').catch(() => undefined)
  if (file) {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(1024))
    if (buffer.toString('latin1', 0, bytesRead).toLowerCase().includes('charset')) return type
  }
  return `${type}; charset=utf-8`
}

const escape = (value: string) =>
  value.replace(/[&<>"]/gu, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)

function listing(path: string, names: Array<{ name: string; directory: boolean }>) {
  const title = `Directory listing for ${escape(path)}`
  const items = names
    .sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()))
    .map(({ name, directory }) => {
      const shown = name + (directory ? '/' : '')
      return `<li><a href="${escape(encodeURIComponent(name) + (directory ? '/' : ''))}">${escape(shown)}</a></li>`
    })
  return `<!DOCTYPE HTML>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<title>${title}</title>\n</head>\n<body>\n<h1>${title}</h1>\n<hr>\n<ul>\n${items.join('\n')}\n</ul>\n<hr>\n</body>\n</html>\n`
}

async function serveDirectory(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  target: string,
  fail: (status: number) => void,
) {
  if (!url.pathname.endsWith('/')) {
    response.writeHead(302, {
      Location: url.pathname + '/' + url.search,
      'Content-Length': '0',
    })
    return response.end()
  }
  const index = join(target, 'index.html')
  if ((await stat(index).catch(() => undefined))?.isFile()) {
    response.writeHead(302, {
      Location: url.pathname + 'index.html' + url.search,
      'Content-Length': '0',
    })
    return response.end()
  }
  const entries = await readdir(target, { withFileTypes: true }).catch(() => undefined)
  if (!entries) return fail(404)
  const body = Buffer.from(
    listing(
      decodeURIComponent(url.pathname),
      entries.map((entry) => ({ name: entry.name, directory: entry.isDirectory() })),
    ),
  )
  response.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': String(body.length),
  })
  return response.end(request.method === 'HEAD' ? undefined : body)
}

/** Serves `root` on 127.0.0.1; `port` 0 picks one. Paths resolving outside the root are 404. */
export async function serveStatic(root: string, port: number): Promise<Server> {
  const base = await realpath(root)
  const inside = (path: string) => within(base, path) !== undefined
  const server = createServer(async (request, response) => {
    try {
      response.setHeader('Cache-Control', 'no-store')
      const fail = (status: number) => {
        response.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' })
        response.end(status === 404 ? 'File not found\n' : 'Unsupported method\n')
      }
      if (request.method !== 'GET' && request.method !== 'HEAD') return fail(501)
      let url: URL
      let target: string
      try {
        url = new URL(request.url || '/', 'http://preview')
        const parts = decodeURIComponent(url.pathname)
          .split('/')
          .filter((part) => part && part !== '.')
        if (parts.includes('..') || parts.some((part) => part.includes('\0'))) return fail(404)
        target = await realpath(join(base, ...parts))
        if (!inside(target)) return fail(404)
      } catch {
        return fail(404)
      }
      const info = await stat(target).catch(() => undefined)
      if (!info) return fail(404)
      if (info.isDirectory()) return await serveDirectory(request, response, url, target, fail)
      if (!info.isFile()) return fail(404)
      const type = await contentType(target)
      if (response.destroyed) return
      response.writeHead(200, {
        'Content-Type': type,
        'Content-Length': String(info.size),
        'Last-Modified': info.mtime.toUTCString(),
      })
      if (request.method === 'HEAD') return response.end()
      const file = createReadStream(target)
      const cleanup = () => {
        if (!file.destroyed) file.destroy()
      }
      response.once('close', cleanup)
      file.on('error', () => {
        response.off('close', cleanup)
        if (!response.destroyed) response.destroy()
      })
      file.once('close', () => response.off('close', cleanup))
      file.pipe(response)
    } catch {
      if (!response.headersSent && !response.destroyed) {
        response.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' })
        response.end('Internal server error\n')
      } else if (!response.destroyed) {
        response.destroy()
      }
    }
  })
  server.listen(port, '127.0.0.1')
  await once(server, 'listening')
  return server
}
