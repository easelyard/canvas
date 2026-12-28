import { randomBytes } from 'node:crypto'
import { Readable } from 'node:stream'
import { RequestError } from './errors.ts'
import { mediaPath } from '../shared/blob-url.ts'

export function contentDisposition(
  filename: string,
  mode: 'attachment' | 'inline' = 'attachment',
): string {
  const fallback = filename.replace(/[^\x20-\x7e]|["\\]/gu, '_')
  const encoded = encodeURIComponent(filename).replace(
    /[!'()*]/gu,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  )
  return `${mode}; filename="${fallback}"; filename*=UTF-8''${encoded}`
}

export interface DownloadResponse {
  body: Readable
  headers: Record<string, string>
  readRange?(start: number, end: number): Promise<Readable | undefined>
}
interface MediaTicket {
  path: string
  download: boolean
  session: string
  expiresAt: number
}
export type ReadMedia = (
  path: string,
  session: string,
  download: boolean,
) => Promise<DownloadResponse | undefined>
// A ticket is a capability URL for one file, good for ten minutes: `<img src>` carries no token,
// so the URL itself is the grant. Every open sweeps the expired ones, which is the whole bound.
const lifetime = 10 * 60_000

function mediaHeaders(media: DownloadResponse, origins: ReadonlySet<string>) {
  const headers = new Headers(media.headers)
  headers.set('Cache-Control', 'private, no-store')
  headers.set('Referrer-Policy', 'no-referrer')
  headers.set('X-Content-Type-Options', 'nosniff')
  headers.set('Cross-Origin-Resource-Policy', 'cross-origin')
  const pdf = headers.get('Content-Type')?.split(';')[0] === 'application/pdf'
  headers.set(
    'Content-Security-Policy',
    `default-src 'none'; ${pdf ? '' : 'sandbox; '}frame-ancestors 'self' ${[...origins].join(' ')}`.trim(),
  )
  headers.delete('X-Frame-Options')
  return headers
}

function parseByteRange(range: string, size: number) {
  const match = /^bytes=(\d*)-(\d*)$/u.exec(range)
  let start = 0,
    end = size - 1
  if (match && (match[1] || match[2])) {
    start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]))
    end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1
  } else start = size
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= size)
    return undefined
  return { start, end }
}

function applyRange(headers: Headers, range: string | undefined, size: number) {
  if (!range) return { status: 200, start: 0, end: size - 1 }
  const parsed = parseByteRange(range, size)
  if (!parsed) {
    headers.set('Content-Range', `bytes */${size}`)
    headers.delete('Content-Length')
    return undefined
  }
  headers.set('Content-Range', `bytes ${parsed.start}-${parsed.end}/${size}`)
  headers.set('Content-Length', String(parsed.end - parsed.start + 1))
  return { status: 206, ...parsed }
}

export class MediaTickets {
  private tickets = new Map<string, MediaTicket>()
  private readonly validSession
  private readonly read
  private readonly origins
  private readonly now

  constructor(
    validSession: (session: string) => boolean,
    read: ReadMedia,
    origins: ReadonlySet<string>,
    now = Date.now,
  ) {
    this.validSession = validSession
    this.read = read
    this.origins = origins
    this.now = now
  }

  async create(path: string, session: string, download = false) {
    if (!mediaPath.test(path) || !this.validSession(session)) return
    const media = await this.read(path, session, download)
    if (!media) return
    media.body.destroy()
    if (!this.validSession(session)) return
    const now = this.now()
    for (const [id, ticket] of this.tickets)
      if (ticket.expiresAt <= now || !this.validSession(ticket.session)) this.tickets.delete(id)
    const id = randomBytes(32).toString('base64url'),
      expiresAt = now + lifetime
    this.tickets.set(id, { path, session, download, expiresAt })
    return { url: `/api/media/${id}`, expiresAt }
  }

  private live(ticket: MediaTicket) {
    return ticket.expiresAt > this.now() && this.validSession(ticket.session)
  }

  async open(id: string, method: string, range?: string): Promise<Response | undefined> {
    const ticket = this.tickets.get(id)
    if (!ticket) return
    if (!this.live(ticket)) {
      this.tickets.delete(id)
      return
    }
    const media = await this.read(ticket.path, ticket.session, ticket.download)
    if (!media) return
    if (!this.live(ticket)) {
      media.body.destroy()
      return
    }
    const headers = mediaHeaders(media, this.origins)
    const length = headers.get('Content-Length')
    const size = length === null ? NaN : Number(length)
    if (!Number.isSafeInteger(size) || size < 0) {
      media.body.destroy()
      throw new RequestError(400, 'Invalid media length')
    }
    headers.set('Accept-Ranges', 'bytes')
    const applied = applyRange(headers, range, size)
    if (!applied) {
      media.body.destroy()
      return new Response(null, { status: 416, headers })
    }
    const { status, start, end } = applied
    if (method === 'HEAD') {
      media.body.destroy()
      return new Response(null, { status, headers })
    }
    if (range && media.readRange) {
      media.body.destroy()
      const body = await media.readRange(start, end)
      if (!body) return
      if (!this.live(ticket)) {
        body.destroy()
        return
      }
      return new Response(Readable.toWeb(body) as ReadableStream, { status, headers })
    }
    const source = media.body
    async function* bytes() {
      let position = 0
      try {
        for await (const chunk of source) {
          const buffer = Buffer.from(chunk),
            next = position + buffer.length
          if (next > start && position <= end)
            yield buffer.subarray(
              Math.max(0, start - position),
              Math.min(buffer.length, end + 1 - position),
            )
          position = next
          if (position > end) break
        }
      } finally {
        source.destroy()
      }
    }
    const body = range ? Readable.from(bytes()) : source
    return new Response(Readable.toWeb(body) as ReadableStream, { status, headers })
  }
}
