import { aggregateStatus } from '../shared/status.ts'
import { isCompletionToken, sameCompletion, type CompletionToken } from '../shared/completion.ts'
import type { WindowMetadata } from '../shared/window-metadata.ts'
import { Events } from './channels.ts'
import type { RuntimeConnection } from './model.ts'
import type { Store } from './state.ts'
import type { RuntimeSnapshot } from './runtimes.ts'

interface ReadRecord {
  id: string
  connection: string
  bootId: string
  read: Record<string, number>
}
const kind = 'completion-read'
/** What is known of one connection's windows, over the connection it was learnt on. */
interface Known {
  connection: string
  windows: Map<string, WindowMetadata>
  /**
   * The server generation this connection carries. A terminal server that starts again drops the
   * connection, so a connection carries exactly one generation; any other is an overtaken report.
   */
  bootId?: string
  /** The last full snapshot taken in, and the observer that took it. */
  snapshot?: { owner: object; revision: number }
}

/** One single-user Canvas owns these read watermarks; browser views only acknowledge them. */
export class CompletionReads {
  private known = new Map<string, Known>()
  /** The connections whose reads changed. */
  readonly changes = new Events<string>()
  private readonly store

  constructor(store: Store) {
    this.store = store
    store.on('change', this.pruneRuntimes)
    store.once('close', () => {
      store.off('change', this.pruneRuntimes)
      this.changes[Symbol.dispose]()
      this.known.clear()
    })
  }
  /** What is known of the connection over its connection, which a new connection starts afresh. */
  private runtimeConnection(connection: RuntimeConnection): string {
    return JSON.stringify([
      connection.connectionId,
      connection.id,
      connection.runtime,
      connection.herdrSession || null,
      connection.herdrSocket || null,
      connection.transport,
      connection.target || null,
      connection.sshIdentityFile || null,
      connection.sshKnownHostsFile || null,
    ])
  }
  private knownOf(connection: RuntimeConnection): Known {
    const identity = this.runtimeConnection(connection)
    let known = this.known.get(connection.id)
    if (known?.connection !== identity)
      this.known.set(connection.id, (known = { connection: identity, windows: new Map() }))
    return known
  }
  private windowsOf(connection: RuntimeConnection) {
    const known = this.known.get(connection.id)
    return known?.connection === this.runtimeConnection(connection) ? known.windows : undefined
  }
  private current(connection: RuntimeConnection) {
    const current = this.store.resolveRuntime(connection.id)?.runtime
    return !!current && this.runtimeConnection(current) === this.runtimeConnection(connection)
  }
  private record(connection: RuntimeConnection, bootId: string) {
    const record = this.store.get<ReadRecord>(kind, connection.id)
    return record?.connection === this.runtimeConnection(connection) && record.bootId === bootId
      ? record
      : undefined
  }
  private pruneRuntimes = () => {
    const connected = (id: string, identity: string) =>
      this.store.resolveRuntime(id)?.runtime &&
      this.runtimeConnection(this.store.resolveRuntime(id)!.runtime) === identity
    for (const [id, known] of this.known)
      if (!connected(id, known.connection)) this.known.delete(id)
    for (const record of this.store.list<ReadRecord>(kind))
      if (!connected(record.id, record.connection)) {
        this.known.get(record.id)?.windows.clear()
        this.store.remove(kind, record.id)
      }
  }
  observeSnapshot(
    connection: RuntimeConnection,
    windows: WindowMetadata[],
    state: { bootId: string; revision: number },
    owner: object,
  ) {
    if (!this.current(connection)) return
    const known = this.knownOf(connection),
      previous = known.snapshot
    if (known.bootId !== undefined && known.bootId !== state.bootId) return
    if (previous?.owner === owner && previous.revision > state.revision) return
    known.bootId = state.bootId
    known.snapshot = { owner, revision: state.revision }
    for (const window of windows) this.observe(connection, window)
    const present = new Set(windows.map((window) => window.id))
    for (const id of known.windows.keys()) if (!present.has(id)) known.windows.delete(id)
    const record = this.record(connection, state.bootId)
    if (record) {
      // Panes can move between windows; only a full connection snapshot proves removal.
      const panes = new Set(windows.flatMap((window) => window.panes.map((pane) => pane.id)))
      const removed = Object.keys(record.read).filter((id) => !panes.has(id))
      if (removed.length) {
        for (const id of removed) delete record.read[id]
        this.store.put(kind, record)
      }
    }
  }
  observe(connection: RuntimeConnection, metadata: WindowMetadata): WindowMetadata {
    if (!this.current(connection) || !metadata.bootId) return metadata
    const known = this.knownOf(connection),
      { windows } = known
    if (known.bootId !== undefined && known.bootId !== metadata.bootId) return metadata
    known.bootId = metadata.bootId
    if (!this.record(connection, metadata.bootId) && this.store.get(kind, connection.id))
      this.store.remove(kind, connection.id)
    const old = windows.get(metadata.id)
    if (old?.bootId === metadata.bootId)
      metadata = {
        ...metadata,
        panes: metadata.panes.map((pane) => {
          const prior = old.panes.find((value) => value.id === pane.id)
          return prior?.stateSequence !== undefined &&
            pane.stateSequence !== undefined &&
            prior.stateSequence > pane.stateSequence
            ? prior
            : pane
        }),
      }
    metadata = this.project(connection, metadata)
    windows.set(metadata.id, metadata)
    return metadata
  }
  project(connection: RuntimeConnection, metadata: WindowMetadata): WindowMetadata {
    if (metadata.readAuthority === 'native') return metadata
    const record = metadata.bootId && this.record(connection, metadata.bootId)
    const panes = metadata.panes.map((pane) => {
      const completion = pane.completion
      if ((pane.status !== 'done' && pane.status !== 'idle') || !completion) return pane
      return {
        ...pane,
        status:
          record && (record.read[pane.id] ?? -1) >= completion.sequence
            ? ('idle' as const)
            : ('done' as const),
      }
    })
    return {
      ...metadata,
      panes,
      status: panes.length ? aggregateStatus(panes.map((pane) => pane.status)) : metadata.status,
    }
  }
  completion(
    connection: RuntimeConnection,
    paneId: string,
  ): { windowId: string; completion: CompletionToken } | undefined {
    if (!this.current(connection)) return
    for (const window of this.windowsOf(connection)?.values() || []) {
      const pane = window.panes.find((pane) => pane.id === paneId)
      if (pane?.completion) return { windowId: window.id, completion: pane.completion }
    }
  }
  acknowledge(
    connection: RuntimeConnection,
    windowId: string,
    paneId: string,
    token: unknown,
  ): boolean {
    if (!this.current(connection) || !isCompletionToken(token)) return false
    const window = this.windowsOf(connection)?.get(windowId)
    if (window?.readAuthority === 'native') return false
    const pane = window?.panes.find((pane) => pane.id === paneId)
    if (!pane?.completion || !sameCompletion(pane.completion, token)) return false
    const existing = this.record(connection, token.bootId)
    if ((existing?.read[paneId] ?? -1) >= token.sequence) return false
    const record: ReadRecord = existing || {
      id: connection.id,
      connection: this.runtimeConnection(connection),
      bootId: token.bootId,
      read: {},
    }
    record.read[paneId] = token.sequence
    this.store.put(kind, record)
    this.changes.emit(connection.connectionId)
    return true
  }
  removeWindow(connection: RuntimeConnection, windowId: string) {
    this.windowsOf(connection)?.delete(windowId)
  }
  disconnected(runtimeId: string) {
    this.known.delete(runtimeId)
  }
  projectTopology(connection: RuntimeConnection, listing: RuntimeSnapshot): RuntimeSnapshot {
    if (connection.runtime === 'hc') return listing
    const windows = this.windowsOf(connection)
    if (listing.status !== 'online' || listing.error || !this.current(connection) || !windows)
      return listing
    return {
      ...listing,
      spaces: listing.spaces.map((space) => ({
        ...space,
        terminals: space.terminals.map((window) => {
          const known = windows.get(window.id)
          if (!known) return window
          const panes = window.panes.map((pane) => {
            const native = known.panes.find(
              (value) =>
                value.id === pane.id &&
                value.stateSequence !== undefined &&
                value.stateSequence === pane.stateSequence,
            )
            return native
              ? {
                  ...pane,
                  status: native.status,
                  ...(native.completion ? { completion: native.completion } : {}),
                }
              : pane
          })
          return this.project(connection, { ...window, bootId: known.bootId, panes })
        }),
      })),
    }
  }
}
