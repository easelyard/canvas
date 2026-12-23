import type { TerminalConnection } from '../../utils/terminal/terminal-channels.ts'
import { api, apiUrl, requireCurrentApi, uuid, type ApiContext } from '../../api/api.ts'
import { createRequestQueue } from '../request-queue.ts'

interface UrlRequest {
  id: string
  url: string
  forwarded: boolean
}
const queue = createRequestQueue<UrlRequest>()
export const { current: urlRequest, dismiss: dismissUrl, clear: clearUrls } = queue

export function presentUrl(value: UrlRequest) {
  let url: URL
  try {
    if (value.forwarded) {
      const relative = new URL(value.url, 'http://canvas.invalid')
      url = apiUrl(relative.pathname + relative.search)
      url.hash = relative.hash
    } else url = new URL(value.url)
  } catch {
    return
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return
  if (value.forwarded && !/^\/api\/forward\/[A-Za-z0-9_-]{43}\//u.test(value.url)) return
  queue.add({ ...value, url: url.href })
}
export function receiveUrl(
  connection: TerminalConnection,
  message: Record<string, unknown>,
): boolean {
  if (message.type !== 'open-url') return false
  const { id, url, forwarded } = message
  if (
    typeof id !== 'string' ||
    !id ||
    id.length > 256 ||
    typeof url !== 'string' ||
    typeof forwarded !== 'boolean'
  )
    return true
  if (queue.first(connection, id)) presentUrl({ id, url, forwarded })
  connection.send({ type: 'url-received', id })
  return true
}

/** Connection-local web services go through the scoped forward and its confirmation dialog. */
export function forwardSourceUrl(
  connectionId: string,
  url: string,
  context: ApiContext,
  signal?: AbortSignal,
) {
  return api<{ url: string; forwarded: boolean }>(
    '/api/urls',
    { method: 'POST', body: JSON.stringify({ connectionId, url }), signal },
    context,
  )
}
export async function presentSourceUrl(connectionId: string, url: string, context: ApiContext) {
  const opened = await forwardSourceUrl(connectionId, url, context)
  requireCurrentApi(context)
  presentUrl({ id: uuid(), ...opened })
}
