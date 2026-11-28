// A loopback static server for `canvas preview`: files under one root, never cached.
import { createReadStream } from 'node:fs'
import { open, readdir, realpath, stat } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { join, relative, sep } from 'node:path'
import { getMimeType } from 'hono/utils/mime'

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
  const file = await open(path, 'r').catch(() => undefined)
  try {
    const head = Buffer.alloc(1024)
    const { bytesRead } = file ? await file.read(head, 0, 1024, 0) : { bytesRead: 0 }
    if (head.subarray(0, bytesRead).toString('latin1').toLowerCase().includes('charset'))
      return type
  } finally {
    await file?.close()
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

/** Serves `root` on 127.0.0.1; `port` 0 picks one. Paths resolving outside the root are 404. */
export async function serveStatic(root: string, port: number): Promise<Server> {
  const base = await realpath(root)
  const inside = (path: string) => {
    const rel = relative(base, path)
    return rel === '' || (!rel.startsWith('..' + sep) && rel !== '..' && !rel.startsWith(sep))
  }
  const server = createServer(async (request, response) => {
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
    if (info.isDirectory()) {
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
    if (!info.isFile()) return fail(404)
    response.writeHead(200, {
      'Content-Type': await contentType(target),
      'Content-Length': String(info.size),
      'Last-Modified': info.mtime.toUTCString(),
    })
    if (request.method === 'HEAD') return response.end()
    createReadStream(target)
      .on('error', () => response.destroy())
      .pipe(response)
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => resolve())
  })
  return server
}
