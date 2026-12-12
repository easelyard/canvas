// One HTTP request carried by one machine byte stream. The stream is a WebSocket duplex, not a
// net.Socket: Node's own request timeout calls `socket.setTimeout` and would crash the server, so
// waiting for the headers is a timer here instead, and the stream is left alone once they arrive.
import {
  request as httpRequest,
  type ClientRequest,
  type IncomingMessage,
  type OutgoingHttpHeaders,
} from 'node:http'
import type { Duplex } from 'node:stream'

export interface StreamRequestOptions {
  method?: string
  path: string
  headers: OutgoingHttpHeaders
  /** How long to wait for response headers, or for an upgrade, before destroying the request. */
  timeoutMs: number
}

export function streamRequest(
  stream: Duplex,
  options: StreamRequestOptions,
  onResponse: (incoming: IncomingMessage) => void,
): ClientRequest {
  let timer: NodeJS.Timeout | undefined
  const upstream = httpRequest(
    {
      method: options.method,
      path: options.path,
      headers: options.headers,
      // A machine stream outlives the request: the caller closes it with the response.
      createConnection: () => stream as unknown as import('node:net').Socket,
    },
    (incoming) => {
      clearTimeout(timer)
      onResponse(incoming)
    },
  )
  timer = setTimeout(
    () => upstream.destroy(new Error('Machine stream timed out')),
    options.timeoutMs,
  )
  timer.unref()
  upstream.once('upgrade', () => clearTimeout(timer))
  return upstream
}
