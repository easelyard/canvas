import { serverTime } from './server-time.ts'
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
  type RuntimeConnection,
  connectionRuntime,
  type ResolvedRuntime,
  connectionKey,
  type Composer,
  type SharedState,
} from './model.ts'

interface DirectorySpace {
  id: string
  name: string
  terminals: { id: string; nativeTabId: string; name: string }[]
}
interface Directory {
  id: string
  spaces: DirectorySpace[]
}
export class Store extends EventEmitter {
  db: DatabaseSync
  readonly presence: Presence
  readonly instanceId = randomUUID()
  revision = 0
  readonly access: AccessRecords
  readonly canvases: CanvasRecords
  readonly contents: ContentRecords
  readonly assets: AssetRecords
  readonly automation: AutomationRecords
  private readonly directories = new Map<string, DirectorySpace[]>()
  private readonly terminals = new Map<
    string,
    { runtimeId: string; nativeSpaceId: string; nativeTabId: string; name: string }
  >()
  private readonly latestRead = new Map<string, number>()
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
    for (const { id, spaces } of this.list<Directory>('directory')) this.indexDirectory(id, spaces)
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
  terminal(id: string) {
    return this.terminals.get(id)
  }
  requireTerminal(id: string) {
    const terminal = this.terminal(id)
    if (!terminal) throw new Error('Terminal not found')
    return terminal
  }
  findTerminalId(runtimeId: string, nativeTabId: string) {
    for (const space of this.directory(runtimeId)) {
      const terminal = space.terminals.find((t) => t.nativeTabId === nativeTabId)
      if (terminal) return terminal.id
    }
  }
  terminalId(runtimeId: string, nativeTabId: string) {
    const id = this.findTerminalId(runtimeId, nativeTabId)
    if (!id) throw new Error('Terminal not found')
    return id
  }
  directory(runtimeId: string) {
    return this.directories.get(runtimeId) ?? []
  }
  private indexDirectory(runtimeId: string, spaces: DirectorySpace[]) {
    this.directories.set(runtimeId, spaces)
    for (const space of spaces)
      for (const { id, nativeTabId, name } of space.terminals)
        this.terminals.set(id, { runtimeId, nativeSpaceId: space.id, nativeTabId, name })
  }

  /** Only a complete listing from the current endpoint or a confirmed edit can change identity. */
  reconcileDirectory(
    runtime: RuntimeConnection,
    spaces:
      | readonly {
          id: string
          name: string
          terminals: readonly { id: string; name: string }[]
        }[]
      | undefined,
    at: number,
  ) {
    const current = this.resolveRuntime(runtime.id)
    if (
      !current ||
      connectionKey(current.runtime) !== connectionKey(runtime) ||
      at < (this.latestRead.get(runtime.id) ?? 0)
    )
      return false
    if (!spaces) {
      this.latestRead.set(runtime.id, at)
      return false
    }
    const before = this.directory(runtime.id)
    const old = new Map(
      before.flatMap((space) => space.terminals.map((t) => [t.nativeTabId, t.id] as const)),
    )
    const seen = new Set<string>()
    const next = spaces.map((space) => ({
      id: space.id,
      name: space.name,
      terminals: space.terminals.map(({ id: nativeTabId, name }) => {
        if (seen.has(nativeTabId)) throw new Error('Duplicate native tab')
        seen.add(nativeTabId)
        let id = old.get(nativeTabId)
        if (!id) {
          do id = newId('terminal', randomBytes(12))
          while (this.terminals.has(id))
        }
        old.delete(nativeTabId)
        return { id, nativeTabId, name }
      }),
    }))
    if (!isDeepStrictEqual(before, next))
      this.saveDirectory(runtime.id, next, new Set(old.values()))
    this.latestRead.set(runtime.id, at)
    return next
  }

  registerTerminal(runtimeId: string, nativeSpaceId: string, nativeTabId: string, name: string) {
    const existing = this.findTerminalId(runtimeId, nativeTabId)
    if (existing) return existing
    const { runtime } = this.requireRuntime(runtimeId)
    const spaces = this.directory(runtimeId).map((space) => ({
      id: space.id,
      name: space.name,
      terminals: space.terminals.map((t) => ({ id: t.nativeTabId, name: t.name })),
    }))
    let space = spaces.find((s) => s.id === nativeSpaceId)
    if (!space) spaces.push((space = { id: nativeSpaceId, name: nativeSpaceId, terminals: [] }))
    space.terminals.push({ id: nativeTabId, name })
    this.reconcileDirectory(runtime, spaces, serverTime())
    return this.terminalId(runtimeId, nativeTabId)
  }
  removeTerminal(id: string) {
    const target = this.terminal(id)
    if (!target) return
    const { runtimeId } = target
    this.removeTerminals(this.requireRuntime(runtimeId).runtime, [target.nativeTabId])
  }
  removeTerminals(runtime: RuntimeConnection, nativeTabs: readonly string[]) {
    const runtimeId = runtime.id
    const current = this.resolveRuntime(runtimeId)
    if (!current || connectionKey(current.runtime) !== connectionKey(runtime)) return
    const tabs = new Set(nativeTabs),
      closed = new Set<string>()
    const spaces = this.directory(runtimeId).map((space) => ({
      ...space,
      terminals: space.terminals.filter((t) => {
        if (!tabs.has(t.nativeTabId)) return true
        closed.add(t.id)
        return false
      }),
    }))
    if (closed.size) this.saveDirectory(runtimeId, spaces, closed)
    this.latestRead.set(runtimeId, serverTime())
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
      this.retireDirectories(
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
      this.retireDirectories([runtime.id], () => {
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
      this.retireDirectories(ids, () => {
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
  /** Endpoint edits and the old terminal references commit together. Publish only after commit. */
  private retireDirectories(ids: string[], edit: () => void) {
    using transaction = this.begin()
    edit()
    const retired = ids.map((id) => {
      const closed = new Set(this.directory(id).flatMap((s) => s.terminals.map((t) => t.id)))
      this.writeDirectory(id, [], closed)
      return { id, closed }
    })
    transaction.commit()
    for (const { id, closed } of retired) {
      this.unindex(closed)
      this.directories.delete(id)
      this.latestRead.delete(id)
    }
  }
  private unindex(closed: Set<string>) {
    for (const id of closed) this.terminals.delete(id)
  }
  private saveDirectory(runtimeId: string, spaces: DirectorySpace[], closed: Set<string>) {
    using transaction = this.begin()
    this.writeDirectory(runtimeId, spaces, closed)
    transaction.commit()
    this.unindex(closed)
    this.indexDirectory(runtimeId, spaces)
    if (closed.size) this.changed()
  }
  private writeDirectory(runtimeId: string, spaces: DirectorySpace[], closed: Set<string>) {
    if (spaces.length) this.upsert('directory', runtimeId, { id: runtimeId, spaces })
    else this.erase('directory', runtimeId)
    if (closed.size) {
      this.canvases.forgetWindows(closed)
      this.contents.removeComposers(closed)
      this.automation.removeWindows(runtimeId, [...closed])
    }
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
