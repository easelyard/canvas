// The live event stream of state changes, what the connections list, and notifications.
import { Hono } from 'hono'
import type { Connection } from '../model.ts'
import { notificationKey, type CanvasNotification } from '../../shared/notification.ts'
import type { DeviceEvent, DeviceSummary } from '../../shared/presence.ts'
import type { RuntimeSnapshot } from '../runtime.ts'
import type { AppEnv } from './context.ts'

function deviceChange(
  pageKey: string,
  devices: DeviceSummary[],
  previous: Map<string, string>,
): { frame: string; avatars: Map<string, string> } {
  const data: DeviceEvent = {
    pageKey,
    devices: devices.map((device) =>
      previous.get(device.id) === device.avatar ? { ...device, avatar: '' } : device,
    ),
  }
  return {
    frame: `event: devices\ndata: ${JSON.stringify(data)}\n\n`,
    avatars: new Map(devices.map(({ id, avatar }) => [id, avatar])),
  }
}

export const eventsApi = new Hono<AppEnv>().get('/api/events', (c) => {
  const { store, accounts, terminals, watchers } = c.var.app
  const session = c.var.session
  const encoder = new TextEncoder()
  let controller: ReadableStreamDefaultController<Uint8Array>
  let statePending = false
  // A slow browser is sent each notice as last raised, not every state it passed through.
  const notificationQueue = new Map<string, string>()
  let heartbeat: ReturnType<typeof setInterval> | undefined
  let notifications: Disposable | undefined
  // A browser that is slow is sent each connection as last read, not the readings in between.
  const listings = new Map<string, string>()
  let listed: Disposable | undefined
  let viewing: Disposable | undefined
  let closed = false
  let devicesPending = false
  let avatars = new Map<string, string>()
  const page = store.presence.open(session, () => {
    if (closed || !checkSession()) return
    devicesPending = true
    flush()
  })
  // Compute avatar changes only when sending. A slow stream may skip intermediate reports.
  const deviceEvent = () => {
    const change = deviceChange(page.pageKey, store.presence.list(), avatars)
    avatars = change.avatars
    return change.frame
  }
  const flush = () => {
    if (!closed && (controller.desiredSize ?? 0) > 0) {
      let event: string | undefined
      if (statePending) {
        statePending = false
        event = stateEvent()
      }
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
      if (!event && devicesPending) {
        devicesPending = false
        event = deviceEvent()
      }
      if (event) controller.enqueue(encoder.encode(event))
    }
  }
  const close = (unauthorized = false) => {
    if (closed) return
    closed = true
    clearInterval(heartbeat)
    page[Symbol.dispose]()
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
    if (!store.access.mayRead(session)) {
      close(true)
      return false
    }
    return true
  }
  const stateEvent = () => `event: state\ndata: ${JSON.stringify(store.snapshot())}\n\n`
  const publish = () => {
    if (closed || !checkSession()) return
    // Keep only the latest snapshot when a browser is temporarily slow.
    statePending = true
    flush()
  }
  const stopped = () => close()
  const publishAccount = () => {
    if (!closed && checkSession())
      controller.enqueue(
        encoder.encode(
          `event: account\ndata: ${JSON.stringify({ username: accounts.account.username })}\n\n`,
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
  const publishListing = (listing: RuntimeSnapshot) => {
    if (closed || !checkSession()) return
    listings.set(listing.id, `event: topology\ndata: ${JSON.stringify(listing)}\n\n`)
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
      listed = watchers.changes.subscribe(publishListing)
      viewing = watchers.view()
      // State and the page key arrive together before any updates.
      if (checkSession()) controller.enqueue(encoder.encode(stateEvent() + deviceEvent()))
    },
    pull: flush,
    cancel: () => close(),
  })
  c.header('Content-Type', 'text/event-stream')
  c.header('X-Accel-Buffering', 'no')
  c.header('Connection', 'keep-alive')
  return c.body(stream)
})
