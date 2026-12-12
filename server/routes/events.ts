// The live event stream of state changes, what the connections list, and notifications.
import { Hono } from 'hono'
import { type Connection } from '../state.ts'
import { notificationKey, type CanvasNotification } from '../../shared/notification.ts'
import type { RuntimeResource } from '../runtimes.ts'
import type { RouteContext } from './context.ts'

export function eventRoutes({ store, account, terminals, options }: RouteContext) {
  const app = new Hono()
  app.get('/api/events', (c) => {
    const session = c.get('session')
    const encoder = new TextEncoder()
    let controller: ReadableStreamDefaultController<Uint8Array>
    let pending: string | undefined
    // A slow browser is sent each notice as last raised, not every state it passed through.
    const notificationQueue = new Map<string, string>()
    let heartbeat: ReturnType<typeof setInterval> | undefined
    let notifications: Disposable | undefined
    // A browser that is slow is sent each connection as last read, not the readings in between.
    const listings = new Map<string, string>()
    let listed: Disposable | undefined
    let viewing: Disposable | undefined
    let closed = false
    const flush = () => {
      if (!closed && (controller.desiredSize ?? 0) > 0) {
        let event = pending
        pending = undefined
        if (!event) {
          const raised = notificationQueue.entries().next().value
          if (raised) {
            notificationQueue.delete(raised[0])
            event = raised[1]
          }
        }
        if (!event) {
          const next = listings.entries().next().value
          if (next) {
            listings.delete(next[0])
            event = next[1]
          }
        }
        if (event) controller.enqueue(encoder.encode(event))
      }
    }
    const close = (unauthorized = false) => {
      if (closed) return
      closed = true
      clearInterval(heartbeat)
      notifications?.[Symbol.dispose]()
      listed?.[Symbol.dispose]()
      viewing?.[Symbol.dispose]()
      listings.clear()
      notificationQueue.clear()
      store.off('change', publish)
      store.off('sessions', checkSession)
      store.off('close', stopped)
      store.off('account', publishAccount)
      c.req.raw.signal.removeEventListener('abort', aborted)
      try {
        if (unauthorized) controller.enqueue(encoder.encode('event: unauthorized\ndata: {}\n\n'))
        controller.close()
      } catch {
        /* A disconnected reader is already closed. */
      }
    }
    const checkSession = () => {
      if (!store.hasSession(session)) {
        close(true)
        return false
      }
      return true
    }
    const publish = () => {
      if (closed || !checkSession()) return
      const snapshot = store.snapshot()
      // Keep only the latest snapshot when a browser is temporarily slow.
      pending = `event: state\ndata: ${JSON.stringify(snapshot)}\n\n`
      flush()
    }
    const stopped = () => close()
    const publishAccount = () => {
      if (!closed && checkSession())
        controller.enqueue(
          encoder.encode(
            `event: account\ndata: ${JSON.stringify({ username: account.username })}\n\n`,
          ),
        )
    }
    const publishNotification = (notification: CanvasNotification) => {
      if (
        closed ||
        !checkSession() ||
        !store.get<Connection>('connection', notification.connectionId)
      )
        return
      // One notice per subject: the newest state of a pane wins over what it passed through.
      notificationQueue.set(
        notificationKey(notification),
        `event: notification\ndata: ${JSON.stringify(notification)}\n\n`,
      )
      flush()
    }
    const publishListing = (resource: RuntimeResource) => {
      if (closed || !checkSession()) return
      listings.set(resource.id, `event: resources\ndata: ${JSON.stringify(resource)}\n\n`)
      flush()
    }
    const aborted = () => close()
    const stream = new ReadableStream<Uint8Array>({
      start(value) {
        controller = value
        notifications = terminals.notifications.subscribe(publishNotification)
        store.on('change', publish)
        store.on('sessions', checkSession)
        store.on('close', stopped)
        store.on('account', publishAccount)
        c.req.raw.signal.addEventListener('abort', aborted, { once: true })
        if (c.req.raw.signal.aborted) {
          close()
          return
        }
        heartbeat = setInterval(() => {
          if (!closed && checkSession() && (controller.desiredSize ?? 0) > 0)
            controller.enqueue(encoder.encode(': keepalive\n\n'))
        }, 15_000)
        heartbeat.unref()
        // Listening comes first, so the reading this browser causes reaches it. The state goes
        // first all the same: those readings arrive later. A session that ended meanwhile closes
        // the stream here, which ends both.
        listed = options.watchers?.changes.subscribe(publishListing)
        viewing = options.watchers?.view()
        publish()
      },
      pull: flush,
      cancel: () => close(),
    })
    c.header('Content-Type', 'text/event-stream')
    c.header('X-Accel-Buffering', 'no')
    c.header('Connection', 'keep-alive')
    return c.body(stream)
  })
  return app
}
