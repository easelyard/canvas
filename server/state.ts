// The database, and the documents and records in it. Each group of records has a module of its own,
// reached through a field here; this one keeps what they share: transactions, documents, settings,
// connections and runtimes, and the state every browser holds.
import { randomBytes, randomUUID } from 'node:crypto'
import { CanvasError } from '../cli/errors.ts'
import { RequestError } from './errors.ts'
import { EventEmitter } from 'node:events'
import { chmodSync, closeSync, existsSync, mkdirSync, openSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { isDeepStrictEqual } from 'node:util'
import { runtimeIdentity } from '../shared/connection-endpoint.ts'
import { newId } from '../shared/ids.ts'
import {
  orderedIds,
  type NavigationOrder,
  type NavigationOrderKind,
} from '../shared/navigation-order.ts'
import type { StateVersion, StoredAnswer } from '../shared/state-version.ts'
import { defaultSettings, type GlobalSettings } from '../shared/settings.ts'
import { isSystemCanvas, systemCanvases } from '../shared/system-canvases.ts'
import { ACCESS_SCHEMA, AccessRecords } from './access-records.ts'
import { ASSET_SCHEMA, AssetRecords } from './asset-records.ts'
import { AUTOMATION_SCHEMA, AutomationRecords } from './automation/records.ts'
import { CanvasRecords } from './canvas-records.ts'
import { CONTENT_SCHEMA, ContentRecords } from './content-records.ts'
import {
  connectionKey,
  connectionRuntime,
  transports,
  type Connection,
  type ResolvedRuntime,
  type Runtime,
  type SharedState,
  type Transport,
} from './model.ts'
import { DEVICE_SCHEMA, Presence } from './presence.ts'
import { settingsPatchSchema, settingsSchema, type SettingsPatch } from './settings.ts'
import { TerminalDirectory } from './terminal-directory.ts'

/** Documents that belong to one service, and that no other record refers to. */
type ServiceDocument = 'live-server' | 'completion-read'

/** The schema version and whether any table or index exists. */
function schemaState(db: DatabaseSync) {
  return {
    version: Number(db.prepare('PRAGMA user_version').get()!.user_version),
    populated: !!db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get(),
  }
}

/** The database holds every session and record: only its owner reads or writes it. */
function privateFile(path: string) {
  if (path === ':memory:') return
  if (existsSync(path)) chmodSync(path, 0o600)
  else closeSync(openSync(path, 'wx', 0o600))
}

/** A database another Canvas server already holds is not this one's to open. */
function locked(error: unknown, path: string) {
  return (error as { errcode?: number }).errcode === 5
    ? new CanvasError(`Canvas is already running with the data in ${dirname(path)}`)
    : undefined
}

/** Refuses a database this release cannot open, saying what it is and what to do. */
function refuseUnsupported(path: string, { version, populated }: ReturnType<typeof schemaState>) {
  if (version === 1 || (version === 0 && !populated)) return
  throw new CanvasError(
    version === 0
      ? `${path} was made by Canvas 0.x, which 1.0 cannot open. Nothing was changed. 0.x data needs a separate conversion; to try 1.0, set CANVAS_DATA_DIR to a new directory.`
      : `${path} uses Canvas database schema ${version}, newer than this 1.0 server supports. Nothing was changed. Use a newer Canvas, or set CANVAS_DATA_DIR to another directory.`,
  )
}

export class Store extends EventEmitter {
  readonly db: DatabaseSync
  readonly allowedTransports: Transport[]
  readonly instanceId = randomUUID()
  revision = 0
  readonly directory: TerminalDirectory
  readonly access: AccessRecords
  readonly canvases: CanvasRecords
  readonly contents: ContentRecords
  readonly assets: AssetRecords
  readonly automation: AutomationRecords
  readonly presence: Presence
  private closed = false

  constructor(path: string, allowedTransports: Transport[] = [...transports]) {
    super()
    this.setMaxListeners(0)
    this.allowedTransports = allowedTransports
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    // Check through a read-only connection first: closing a write connection would checkpoint the
    // WAL of a database this release refuses, changing files the user was told are untouched.
    if (existsSync(path)) {
      let check: DatabaseSync | undefined
      try {
        check = new DatabaseSync(path, { readOnly: true })
        refuseUnsupported(path, schemaState(check))
      } catch (error) {
        throw locked(error, path) ?? error
      } finally {
        check?.close()
      }
    }
    privateFile(path)
    this.db = new DatabaseSync(path)
    try {
      // Schema 1 is the first supported release. A populated unversioned database is a pre-1.0 installation.
      const state = schemaState(this.db)
      refuseUnsupported(path, state)
      // One server owns a data directory; another fails here instead of sharing its files.
      this.db.exec('PRAGMA locking_mode=EXCLUSIVE; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON')
      if (state.version === 0) {
        using initialization = this.begin()
        this.db.exec(
          [
            'PRAGMA user_version=1',
            'CREATE TABLE documents (kind TEXT, id TEXT, body TEXT, PRIMARY KEY(kind,id))',
            ...ACCESS_SCHEMA,
            ...CONTENT_SCHEMA,
            ...ASSET_SCHEMA,
            ...AUTOMATION_SCHEMA,
            ...DEVICE_SCHEMA,
          ].join('; '),
        )
        initialization.commit()
      }
    } catch (error) {
      this.db.close()
      throw locked(error, path) ?? error
    }
    // A system canvas only owns its background. Its name and generated window
    // layout never enter the editable canvas collection.
    const system = this.db.prepare(
      "INSERT OR IGNORE INTO documents(kind,id,body) VALUES('canvas',?,?)",
    )
    for (const id of systemCanvases) system.run(id, JSON.stringify({ id, name: id, nodes: [] }))
    this.directory = new TerminalDirectory(this)
    this.access = new AccessRecords(this)
    this.canvases = new CanvasRecords(this)
    this.contents = new ContentRecords(this)
    this.assets = new AssetRecords(this)
    this.automation = new AutomationRecords(this)
    this.presence = new Presence(this)
  }

  /**
   * A write transaction: rolled back when its scope ends, unless committed first. Inside another
   * it is a savepoint, whose commit takes effect only with the outer one's.
   */
  begin() {
    const nested = this.db.isTransaction
    this.db.exec(nested ? 'SAVEPOINT nested' : 'BEGIN IMMEDIATE')
    let open = true
    return {
      commit: () => {
        this.db.exec(nested ? 'RELEASE nested' : 'COMMIT')
        open = false
      },
      [Symbol.dispose]: () => {
        if (open) this.db.exec(nested ? 'ROLLBACK TO nested; RELEASE nested' : 'ROLLBACK')
      },
    }
  }

  /** Which state this is now. */
  get version(): StateVersion {
    return { instanceId: this.instanceId, revision: this.revision }
  }
  /** Answers an ordered write with what is stored now, and the state that shows it. */
  answer<Value>(stored: Value): StoredAnswer<Value> {
    return { stored, state: this.version }
  }

  /** Tells every viewer that shared state changed. */
  publish(normalGeometryChanged = false) {
    this.revision++
    this.emit('change', normalGeometryChanged)
  }

  // Documents.
  get<T>(kind: string, id: string): T | undefined {
    const row = this.db.prepare('SELECT body FROM documents WHERE kind=? AND id=?').get(kind, id)
    return row ? JSON.parse(String(row.body)) : undefined
  }

  list<T>(kind: string): T[] {
    return this.db
      .prepare('SELECT body FROM documents WHERE kind=? ORDER BY rowid')
      .all(kind)
      .map((row) => JSON.parse(String(row.body)))
  }

  /** Writes a document in the caller's transaction; the caller publishes the change. */
  upsert(kind: string, id: string, value: unknown) {
    this.db
      .prepare(
        'INSERT INTO documents(kind,id,body) VALUES(?,?,?) ON CONFLICT(kind,id) DO UPDATE SET body=excluded.body',
      )
      .run(kind, id, JSON.stringify(value))
  }

  /** Deletes a document as `upsert` writes one. */
  erase(kind: string, id: string) {
    this.db.prepare('DELETE FROM documents WHERE kind=? AND id=?').run(kind, id)
  }

  /** Writes a service's own document, and publishes the change. */
  put<T extends { id: string }>(kind: ServiceDocument, value: T): T {
    this.upsert(kind, value.id, value)
    this.publish()
    return value
  }

  remove(kind: ServiceDocument, id: string) {
    this.erase(kind, id)
    this.publish()
  }

  // Connections and runtimes.
  /** Finds the owning connection for a globally unique Runtime ID. */
  resolveRuntime(runtimeId: string): ResolvedRuntime | undefined {
    const runtime = this.get<Runtime>('runtime', runtimeId)
    const connection = runtime && this.get<Connection>('connection', runtime.connectionId)
    return runtime && connection
      ? { connection, runtime: connectionRuntime(connection, runtime) }
      : undefined
  }

  requireRuntime(runtimeId: string): ResolvedRuntime {
    const resolved = this.resolveRuntime(runtimeId)
    if (!resolved) throw new RequestError(404, 'Runtime not found')
    return resolved
  }

  requireConnection(id: string): Connection {
    const connection = this.get<Connection>('connection', id)
    if (!connection) throw new RequestError(404, 'Connection not found')
    return connection
  }

  private runtimeIdsOf(connectionId: string): string[] {
    return this.list<Runtime>('runtime')
      .filter((runtime) => runtime.connectionId === connectionId)
      .map((runtime) => runtime.id)
  }

  /** Saves a connection; one that now reaches another machine keeps nothing of the last one. */
  saveConnection(input: Omit<Connection, 'id'> & { id?: string }): Connection {
    const connection = { ...input, id: input.id ?? newId('connection', randomBytes(12)) }
    const { id } = connection
    const previous = this.get<Connection>('connection', id)
    if (previous && connectionKey(previous) !== connectionKey(connection))
      this.directory.retire(this.runtimeIdsOf(id), () => {
        this.access.revokeConnection(id)
        this.automation.removeConnection(id, 'changed')
        this.upsert('connection', id, connection)
      })
    else this.upsert('connection', id, connection)
    this.publish()
    return connection
  }

  removeConnection(id: string) {
    const runtimeIds = this.runtimeIdsOf(id)
    this.directory.retire(runtimeIds, () => {
      this.access.revokeConnection(id)
      this.automation.removeConnection(id)
      this.erase('connection', id)
      for (const runtimeId of runtimeIds) this.erase('runtime', runtimeId)
    })
    this.publish()
  }

  /** Saves a runtime; one that now names another server keeps nothing of the last one. */
  saveRuntime(input: Omit<Runtime, 'id'> & { id?: string }): Runtime {
    this.requireConnection(input.connectionId)
    const runtime = { ...input, id: input.id ?? newId('runtime', randomBytes(12)) }
    const { id } = runtime
    const previous = this.get<Runtime>('runtime', id)
    if (previous && runtimeIdentity(previous) !== runtimeIdentity(runtime))
      this.directory.retire([id], () => {
        this.automation.removeRuntime(id, 'runtime-changed')
        this.upsert('runtime', id, runtime)
      })
    else this.upsert('runtime', id, runtime)
    this.publish()
    return runtime
  }

  removeRuntime(id: string) {
    this.directory.retire([id], () => {
      this.automation.removeRuntime(id)
      this.erase('runtime', id)
    })
    this.publish()
  }

  // Settings.
  settings(): GlobalSettings {
    const stored = this.get<unknown>('settings', 'global')
    return stored === undefined ? defaultSettings() : settingsSchema.parse(stored)
  }

  /** Applies only the given settings; lowering the version cap removes the excess at once. */
  updateSettings(patch: SettingsPatch): GlobalSettings {
    const previous = this.settings()
    const { recording, cli, automation, devices, ...rest } = settingsPatchSchema.parse(patch)
    const settings = settingsSchema.parse({
      ...previous,
      ...rest,
      // A group names only the fields it changes, like the settings themselves.
      recording: { ...previous.recording, ...recording },
      cli: { ...previous.cli, ...cli },
      automation: { ...previous.automation, ...automation },
      devices: { ...previous.devices, ...devices },
    })
    if (isDeepStrictEqual(settings, previous)) return settings
    using transaction = this.begin()
    this.upsert('settings', 'global', settings)
    if (settings.assetVersionLimit !== previous.assetVersionLimit)
      this.assets.prune(settings.assetVersionLimit)
    if (!isDeepStrictEqual(settings.devices, previous.devices))
      this.presence.prune(settings.devices)
    transaction.commit()
    if (settings.terminalTheme !== previous.terminalTheme)
      this.emit('terminal-theme', settings.terminalTheme)
    this.publish(!isDeepStrictEqual(settings.terminalCell, previous.terminalCell))
    return settings
  }

  navigationOrder(): NavigationOrder {
    const saved = this.get<NavigationOrder>('navigation', 'order')
    const ids = (kind: string) =>
      this.db
        .prepare('SELECT id FROM documents WHERE kind=? ORDER BY rowid')
        .all(kind)
        .map((row) => String(row.id))
        .filter((id) => !isSystemCanvas(id))
    return {
      canvases: orderedIds(ids('canvas'), saved?.canvases || []),
      connections: orderedIds(ids('connection'), saved?.connections || []),
    }
  }

  updateNavigationOrder(kind: NavigationOrderKind, ids: string[]): NavigationOrder {
    const current = this.navigationOrder()
    const next = { ...current, [kind]: orderedIds(current[kind], ids) }
    if (isDeepStrictEqual(current, next)) return current
    this.upsert('navigation', 'order', next)
    this.publish()
    return next
  }

  /** What every browser holds. */
  snapshot(): SharedState {
    return {
      navigationOrder: this.navigationOrder(),
      settings: this.settings(),
      ...this.version,
      allowedTransports: this.allowedTransports,
      connections: this.list<Connection>('connection'),
      runtimes: this.list<Runtime>('runtime'),
      ...this.canvases.views(),
      overviewBackground: this.contents.canvasBackground('overview'),
      workingSetBackground: this.contents.canvasBackground('working-set'),
      windowSizes: this.canvases.windowSizes(),
      composers: this.contents.composers(),
      windowReads: Object.fromEntries(this.canvases.windowReads().map(({ id, at }) => [id, at])),
      assets: this.assets.summary(),
      automation: this.automation.summary(),
    }
  }

  close() {
    if (this.closed) return
    this.closed = true
    this.emit('close')
    this.presence.close()
    this.assets.close()
    this.removeAllListeners()
    this.db.close()
  }
}
