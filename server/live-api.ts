// An asciinema server's API, as Canvas's live producer uses it: the calls the CLI's `stream`
// makes, made with a credential Canvas holds for that server instead of the CLI's install id.
// A credential is a UUID the server hands out on its connect page; Canvas makes one itself, shows
// it there, and keeps it, so a stream never depends on the local CLI or its files.
import { randomUUID } from 'node:crypto'

/** A stream as the server tells of it, in its own words. */
export interface LiveStreamResponse {
  id: number
  url: string
  ws_producer_url: string
  run_token?: string
  live?: boolean
  title?: string
}

/** A server's refusal, with what it said in its own words. */
export class LiveApiError extends Error {
  readonly status
  /** The server's own code for it, as its JSON says, such as `run_superseded`. */
  readonly type?: string

  constructor(status: number, message: string, type?: string) {
    super(message)
    this.status = status
    this.type = type
  }
}

/** A credential for a server Canvas has not been authorized on yet: a fresh install id. */
export const liveInstallId = () => randomUUID()

/** Where a server's connect page is, which its owner visits once to claim the credential. */
export const liveConnectUrl = (server: string, installId: string) =>
  `${server}/connect/${installId}`

const REQUEST_MS = 15_000

/**
 * A server's base: http or https, without a trailing slash, a query or a fragment. A server may
 * live under a path, as the API keeps that path too.
 */
export function liveServerBase(value: string): string {
  const url = new URL(value.trim())
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('Not an http URL')
  return `${url.origin}${url.pathname}`.replace(/\/+$/u, '')
}

/** The server's answer, or the refusal it made of the request. */
async function call<T>(
  fetchImpl: typeof fetch,
  url: string,
  installId: string,
  init: RequestInit = {},
): Promise<T> {
  const response = await fetchImpl(url, {
    ...init,
    headers: {
      // The CLI sends the local user's name; a server reads only the password, which is the id.
      Authorization: `Basic ${Buffer.from(`canvas:${installId}`).toString('base64')}`,
      Accept: 'application/json',
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
    },
    // A credential goes to the server it was made for and nowhere a redirect may send it.
    redirect: 'manual',
    signal: AbortSignal.timeout(REQUEST_MS),
  })
  // The body is read either way: only a refusal's short code is kept from it, never its words.
  const body = await response.json().catch(() => undefined)
  if (!response.ok) {
    // What the server said is its own; only its short code is kept, which decides what happens
    // next (a superseded run is resumed as another), never the words around it.
    const said = body as { type?: unknown } | undefined
    const type = typeof said?.type === 'string' ? said.type.slice(0, 64) : undefined
    throw new LiveApiError(
      response.status,
      response.status >= 300 && response.status < 400 ? 'Redirected' : `HTTP ${response.status}`,
      type,
    )
  }
  if (body === undefined) throw new LiveApiError(response.status, 'Not an asciinema server')
  return body as T
}

/** The account's streams, newest first, whose id or URL begins with `prefix`. */
export const liveStreams = (
  server: string,
  installId: string,
  prefix = '',
  fetchImpl: typeof fetch = fetch,
) =>
  call<LiveStreamResponse[]>(
    fetchImpl,
    `${server}/api/v1/user/streams?${new URLSearchParams({ prefix, limit: '10' })}`,
    installId,
  )

/** Whether the server accepts the credential: an authenticated read, as the CLI's own check. */
export async function liveAuthorized(
  server: string,
  installId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  try {
    await call(fetchImpl, `${server}/api/v1/user/streams?limit=1`, installId)
    return true
  } catch (error) {
    if (error instanceof LiveApiError && error.status === 401) return false
    throw error
  }
}

/** A new stream on the account, live from the moment the producer attaches. */
export const liveCreateStream = (
  server: string,
  installId: string,
  fetchImpl: typeof fetch = fetch,
) =>
  call<LiveStreamResponse>(fetchImpl, `${server}/api/v1/streams`, installId, {
    method: 'POST',
    body: JSON.stringify({ live: true }),
  })

/**
 * Sends a stream live, or, given the run token of the run in progress, resumes that run and keeps
 * what viewers already saw; without it the server begins a new run, whatever came before.
 */
export const liveUpdateStream = (
  server: string,
  installId: string,
  id: string,
  runToken?: string,
  fetchImpl: typeof fetch = fetch,
) =>
  call<LiveStreamResponse>(
    fetchImpl,
    `${server}/api/v1/streams/${encodeURIComponent(id)}`,
    installId,
    {
      method: 'PATCH',
      body: JSON.stringify({ live: true, ...(runToken ? { run_token: runToken } : {}) }),
    },
  )
