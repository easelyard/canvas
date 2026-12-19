import { randomUUID } from 'node:crypto'
import { sameCompletion, type CompletionToken } from '../shared/completion.ts'
import type { CanvasNotification, NativeNotification } from '../shared/notification.ts'
import { Events } from './channels.ts'
import type { CompletionReads } from './completion-reads.ts'
import type { RuntimeConnection } from './state.ts'
import type { WindowTransport } from './transport.ts'

/** A completion is one runtime's pane, the same pair every reader here names it by. */
const completionKey = (runtimeId: string, paneId: string) => `${runtimeId}/${paneId}`

/** What the intake asks of an open window. */
interface Window {
  readonly closed: boolean
  readonly proc: Pick<WindowTransport, 'completionSnapshot'>
  agentReports(paneId?: string): boolean
}

/**
 * Native notifications of every connection, each shown once.
 * - herdr sends a connection's notices to every endpoint and Core to every window, so only the connection's
 *   owner (one open window per connection) takes them in; closing it promotes the next.
 * - A program's own notice belongs to the one window showing it, unless its pane's agent reports
 *   its state and so says it already.
 * - A completion waits, briefly, until the connection's read state says it is new.
 */
export class NotificationIntake implements Disposable {
  readonly notifications = new Events<CanvasNotification>()
  private readonly pending = new Map<
    string,
    {
      connection: RuntimeConnection
      notification: CanvasNotification
      timer: ReturnType<typeof setTimeout>
    }
  >()
  private readonly delivered = new Map<string, CompletionToken>()
  private readonly boots = new Map<string, string>()
  /** Which connection each runtime belongs to, for forgetting a whole connection. */
  private readonly owners = new Map<string, string>()

  private readonly reads
  /** The open window that takes in the connection's notices, if any. */
  private readonly owner
  private readonly terminalId
  /** Whether the connection's notices are wanted now. */
  private readonly accepting

  constructor(
    terminalId: (runtimeId: string, nativeTabId: string) => string | undefined,
    reads: CompletionReads | undefined,
    owner: (connection: RuntimeConnection) => Window | undefined,
    accepting: (connectionId: string, runtimeId?: string) => boolean,
  ) {
    this.terminalId = terminalId
    this.reads = reads
    this.owner = owner
    this.accepting = accepting
  }

  /** The connection's windows or native state changed: read its completions through its owner. */
  observe(connection: RuntimeConnection) {
    const owner = this.owner(connection)
    const snapshot = owner?.proc.completionSnapshot()
    if (owner && snapshot) {
      this.reads?.observeSnapshot(connection, snapshot.windows, snapshot.state, owner)
      if (this.boots.get(connection.id) !== snapshot.state.bootId) {
        this.boots.set(connection.id, snapshot.state.bootId)
        this.owners.set(connection.id, connection.connectionId)
        for (const window of snapshot.windows)
          for (const pane of window.panes) {
            const token = this.reads?.completion(connection, pane.id)?.completion || pane.completion
            if (token) this.delivered.set(completionKey(connection.id, pane.id), token)
          }
      }
      this.flush(connection)
    } else if (!owner) {
      this.reads?.disconnected(connection.id)
      this.boots.delete(connection.id)
    }
  }

  /** A notice Canvas itself raises: an Asset arrived, a session began, a recording failed. */
  announce(notification: Omit<CanvasNotification, 'id'>) {
    if (!this.accepting(notification.connectionId)) return
    this.notifications.emit({ ...notification, id: randomUUID() })
  }

  /** A notice that one of the connection's windows raised. */
  receive(connection: RuntimeConnection, window: Window, notification: NativeNotification) {
    if (!this.accepting(connection.connectionId, connection.id) || window.closed) return
    const program = notification.origin === 'program'
    if (program ? window.agentReports(notification.paneId) : this.owner(connection) !== window)
      return
    const { windowId, spaceId: _space, ...notice } = notification
    const event: CanvasNotification = {
      ...notice,
      id: randomUUID(),
      connectionId: connection.connectionId,
      runtimeId: connection.id,
      ...(windowId ? { terminalId: this.terminalId(connection.id, windowId) } : {}),
    }
    if (program || notification.kind !== 'done' || !this.reads) {
      this.notifications.emit(event)
      return
    }
    if (!notification.paneId) return
    const key = completionKey(connection.id, notification.paneId)
    clearTimeout(this.pending.get(key)?.timer)
    const timer = setTimeout(() => this.pending.delete(key), 1000)
    timer.unref()
    this.pending.set(key, { connection, notification: event, timer })
    queueMicrotask(() => this.flush(connection))
  }

  /** Forgets everything about the connection, which is closing. */
  forget(connectionId: string) {
    for (const [runtimeId, owner] of this.owners)
      if (owner === connectionId) {
        this.owners.delete(runtimeId)
        this.boots.delete(runtimeId)
        for (const key of this.delivered.keys())
          if (key.startsWith(`${runtimeId}/`)) this.delivered.delete(key)
      }
    for (const [key, pending] of this.pending)
      if (pending.connection.connectionId === connectionId) {
        clearTimeout(pending.timer)
        this.pending.delete(key)
      }
  }

  forgetRuntime(runtimeId: string) {
    this.owners.delete(runtimeId)
    this.boots.delete(runtimeId)
    for (const [key, pending] of this.pending)
      if (pending.connection.id === runtimeId) {
        clearTimeout(pending.timer)
        this.pending.delete(key)
      }
    for (const key of this.delivered.keys())
      if (key.startsWith(`${runtimeId}/`)) this.delivered.delete(key)
  }

  private flush(connection: RuntimeConnection) {
    if (!this.reads || !this.accepting(connection.connectionId, connection.id)) return
    for (const [key, pending] of this.pending) {
      if (pending.connection.id !== connection.id) continue
      const completion = this.reads.completion(pending.connection, pending.notification.paneId!)
      if (!completion) continue
      if (sameCompletion(this.delivered.get(key), completion.completion)) continue
      clearTimeout(pending.timer)
      this.pending.delete(key)
      this.delivered.set(key, completion.completion)
      if (this.delivered.size > 1000) this.delivered.delete(this.delivered.keys().next().value!)
      this.notifications.emit({
        ...pending.notification,
        terminalId: this.terminalId(connection.id, completion.windowId),
        completion: completion.completion,
      })
    }
  }

  [Symbol.dispose]() {
    this.notifications[Symbol.dispose]()
    for (const pending of this.pending.values()) clearTimeout(pending.timer)
    this.pending.clear()
    this.delivered.clear()
    this.boots.clear()
  }
}
