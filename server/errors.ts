import type { ContentfulStatusCode } from 'hono/utils/http-status'

/** A request the server refuses: the answer carries this status and message. */
export class RequestError extends Error {
  readonly status: ContentfulStatusCode

  constructor(status: ContentfulStatusCode, message: string) {
    super(message)
    this.status = status
  }
}
