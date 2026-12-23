import { DEVICE_SCHEMA, Presence } from './presence.ts'
import { runtimeIdentity } from '../shared/connection-endpoint.ts'
import { systemCanvases } from '../shared/system-canvases.ts'
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { randomBytes, randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { isDeepStrictEqual } from 'node:util'
import { newId } from '../shared/ids.ts'
import { defaultSettings, type GlobalSettings } from '../shared/settings.ts'
import { settingsPatchSchema, settingsSchema, type SettingsPatch } from './settings.ts'
import { TerminalDirectory } from './terminal-directory.ts'
import { AccessRecords, ACCESS_SCHEMA } from './access-records.ts'
import { ContentRecords, CONTENT_SCHEMA } from './content-records.ts'
import { CanvasRecords } from './canvas-records.ts'
import { AssetRecords, ASSET_SCHEMA } from './asset-records.ts'
import { AutomationRecords, AUTOMATION_SCHEMA } from './automation-records.ts'
import {
  orderedIds,
  type NavigationOrder,
  type NavigationOrderKind,
} from '../shared/navigation-order.ts'
import {
  type Connection,
  type Runtime,
  connectionRuntime,
  type ResolvedRuntime,
  connectionKey,
  type Composer,
  type SharedState,
} from './model.ts'

export class Store extends EventEmitter {
  db: DatabaseSync
  readonly presence: Presence
  readonly instanceId = randomUUID()
  revision = 0
  readonly access: AccessRecords
  readonly directory: TerminalDirectory
  readonly canvases: CanvasRecords
  readonly contents: ContentRecords
  readonly assets: AssetRecords
  readonly automation: AutomationRecords
  constructor(path: string) {
    super()
    this.setMaxListeners(0)
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    this.db = new DatabaseSync(path)
    this.db.exec(
      [
        'PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON',
        'CREATE TABLE IF NOT EXISTS documents (kind TEXT, id TEXT, body TEXT, PRIMARY KEY(kind,id))',
        ...ACCESS_SCHEMA,
        ...CONTENT_SCHEMA,
        ...ASSET_SCHEMA,
        ...AUTOMATION_SCHEMA,
        ...DEVICE_SCHEMA,
      ].join('; '),
    )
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
  /** Writes a document in the caller's transaction, which also publishes the change. */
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
  list<T>(kind: string): T[] {
    return this.db
      .prepare(
        "SELECT body FROM documents WHERE kind=? AND NOT(kind='canvas' AND id IN ('overview','working-set')) ORDER BY rowid",
      )
      .all(kind)
      .map((r) => JSON.parse(String(r.body)))
  }
  get<T>(kind: string, id: string): T | undefined {
    const r = this.db.prepare('SELECT body FROM documents WHERE kind=? AND id=?').get(kind, id)
    return r ? JSON.parse(String(r.body)) : undefined
  }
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
    if (!resolved) throw new Error('Runtime not found')
    return resolved
  }
  put<T extends { id?: string }>(kind: string, obj: T): T & { id: string } {
    const resultId =
      obj.id ??
      (kind === 'canvas' || kind === 'connection' || kind === 'runtime' || kind === 'note'
        ? newId(kind, randomBytes(12))
        : randomUUID())
    const result = { ...obj, id: resultId }
    if (kind === 'runtime' && !this.get('connection', (result as unknown as Runtime).connectionId))
      throw new Error('Connection not found')
    const previous =
      kind === 'connection' ? this.get<Connection>('connection', result.id) : undefined
    if (previous && connectionKey(previous) !== connectionKey(result as unknown as Connection)) {
      const runtimes = this.list<Runtime>('runtime').filter((r) => r.connectionId === result.id)
      this.directory.retire(
        runtimes.map((r) => r.id),
        () => {
          this.access.revokeConnection(result.id)
          this.automation.removeConnection(result.id, 'changed')
          this.upsert(kind, result.id, result)
        },
      )
    } else this.upsert(kind, result.id, result)
    this.changed()
    return result
  }
  update<T extends { id: string }>(kind: string, obj: T): T {
    if (!this.get(kind, obj.id)) throw new Error(`${kind} not found`)
    this.upsert(kind, obj.id, obj)
    this.changed()
    return obj
  }
  createRuntime(runtime: Omit<Runtime, 'id'> & { id?: string }): Runtime {
    if (!this.get('connection', runtime.connectionId)) throw new Error('Connection not found')
    const id = runtime.id ?? newId('runtime', randomBytes(12))
    const created = { ...runtime, id } as Runtime
    this.upsert('runtime', id, created)
    this.changed()
    return created
  }
  updateRuntime(runtime: Runtime) {
    const previous = this.get<Runtime>('runtime', runtime.id)
    if (!previous) throw new Error('Runtime not found')
    if (runtimeIdentity(previous) !== runtimeIdentity(runtime)) {
      this.directory.retire([runtime.id], () => {
        this.automation.removeRuntime(runtime.id, 'runtime-changed')
        this.upsert('runtime', runtime.id, runtime)
      })
    } else this.upsert('runtime', runtime.id, runtime)
    this.changed()
    return runtime
  }
  remove(kind: string, id: string) {
    if (kind === 'runtime' || kind === 'connection') {
      const ids =
        kind === 'runtime'
          ? [id]
          : this.list<Runtime>('runtime')
              .filter((r) => r.connectionId === id)
              .map((r) => r.id)
      this.directory.retire(ids, () => {
        if (kind === 'connection') {
          this.access.revokeConnection(id)
          this.automation.removeConnection(id)
          this.erase(kind, id)
        } else this.automation.removeRuntime(id)
        for (const runtimeId of ids) this.erase('runtime', runtimeId)
      })
    } else this.erase(kind, id)
    this.changed()
  }
  private changed(normalGeometryChanged = false) {
    this.revision++
    this.emit('change', normalGeometryChanged)
  }
  /** Tells every viewer that shared state changed. */
  publish(normalGeometryChanged = false) {
    this.changed(normalGeometryChanged)
  }
  snapshot(): SharedState {
    return {
      navigationOrder: this.navigationOrder(),
      settings: this.settings(),
      instanceId: this.instanceId,
      revision: this.revision,
      connections: this.list<Connection>('connection'),
      runtimes: this.list<Runtime>('runtime'),
      ...this.canvases.views(),
      overviewBackground: this.contents.canvasBackground('overview'),
      workingSetBackground: this.contents.canvasBackground('working-set'),
      windowSizes: this.canvases.windowSizes(),
      composers: Object.fromEntries(
        this.list<Composer>('composer').map((composer) => [
          composer.terminalId,
          this.contents.composerView(composer),
        ]),
      ),
      windowReads: Object.fromEntries(this.canvases.windowReads().map(({ id, at }) => [id, at])),
      assets: this.assets.summary(),
      automation: this.automation.summary(),
    }
  }
  settings(): GlobalSettings {
    const stored = this.get<unknown>('settings', 'global')
    return stored === undefined ? defaultSettings() : settingsSchema.parse(stored)
  }
  navigationOrder(): NavigationOrder {
    const saved = this.get<NavigationOrder>('navigation', 'order')
    const ids = (kind: string) =>
      this.db
        .prepare(
          "SELECT id FROM documents WHERE kind=? AND NOT(kind='canvas' AND id IN ('overview','working-set')) ORDER BY rowid",
        )
        .all(kind)
        .map((row) => String(row.id))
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
    this.changed()
    return next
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
    this.changed(!isDeepStrictEqual(settings.terminalCell, previous.terminalCell))
    return settings
  }
  close() {
    this.emit('close')
    this.presence.close()
    this.removeAllListeners()
    this.db.close()
  }
}
