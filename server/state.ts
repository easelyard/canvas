import { serverTime } from './server-time.ts'
import { DEVICE_SCHEMA, Presence } from './presence.ts'
import { runtimeIdentity } from '../shared/connection-endpoint.ts'
import { isSystemCanvas, systemCanvases, MAX_CANVAS_ITEMS } from '../shared/system-canvases.ts'
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { randomBytes, randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { isDeepStrictEqual } from 'node:util'
import { newId } from '../shared/ids.ts'
import { defaultSettings, type GlobalSettings } from '../shared/settings.ts'
import { defaultWindowSize, normalTerminalGrid } from '../shared/window-size.ts'
import { settingsPatchSchema, settingsSchema, type SettingsPatch } from './settings.ts'
import { AccessRecords, ACCESS_SCHEMA } from './access-records.ts'
import { ContentRecords, CONTENT_SCHEMA } from './content-records.ts'
import { AssetRecords, ASSET_SCHEMA } from './asset-records.ts'
import { AutomationRecords, AUTOMATION_SCHEMA } from './automation-records.ts'
import { assetCardSize } from '../shared/assets.ts'
import { layoutFields, type LayoutUpdate } from '../shared/layout.ts'
import { CARD_REMOVAL_UNDO_MS, type CardRemovalResponse } from '../shared/card-removal.ts'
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
  nodeLayoutSchema,
  noteCardSchema,
  noteDocument,
  type Note,
  defaultNoteLayout,
  type NoteNode,
  type CanvasNode,
  type Composer,
  isTerminalNode,
  canvasSchema,
  type Canvas,
  type CanvasView,
  type WindowSize,
  type SharedState,
  LayoutConflict,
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
interface RemovedCard {
  canvasId: string
  node: CanvasNode
  index: number
  sessionId: string
  expiresAt: number
  restored: boolean
}
export class Store extends EventEmitter {
  db: DatabaseSync
  readonly presence: Presence
  readonly instanceId = randomUUID()
  revision = 0
  private removals = new Map<string, RemovedCard>()
  readonly access: AccessRecords
  readonly contents: ContentRecords
  readonly assets: AssetRecords
  readonly automation: AutomationRecords
  private readonly directories = new Map<string, DirectorySpace[]>()
  private readonly terminals = new Map<
    string,
    { runtimeId: string; nativeSpaceId: string; nativeTabId: string; name: string }
  >()
  private readonly latestRead = new Map<string, number>()
  private lastRead = 0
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
    this.contents = new ContentRecords(this)
    this.assets = new AssetRecords(this)
    this.automation = new AutomationRecords(this)
    this.presence = new Presence(this)
    this.on('sessions', () =>
      this.forgetRemovals((item) => !this.access.hasSession(item.sessionId)),
    )
    this.lastRead =
      Number(
        this.db
          .prepare(
            "SELECT max(json_extract(body,'$.at')) AS at FROM documents WHERE kind='window-read'",
          )
          .get()?.at,
      ) || 0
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
    let result = { ...obj, id: resultId }
    if (kind === 'runtime' && !this.get('connection', (result as unknown as Runtime).connectionId))
      throw new Error('Connection not found')
    if (kind === 'note') {
      this.upsert('note', result.id, noteDocument.parse(result))
      this.changed()
      return result
    }
    if (kind === 'canvas') {
      using transaction = this.begin()
      const canvas = result as unknown as Canvas
      const nodes = canvas.nodes.map((node) => {
        if (node.type === 'note') {
          if (!this.hasNote(node.id)) throw new Error('Note not found')
          return noteCardSchema.parse(node)
        }
        if (node.type === 'asset' && !this.assets.get(node.id)) throw new Error('Asset not found')
        return isTerminalNode(node) ? { ...node, ...this.windowSize(node.id) } : node
      })
      result = { ...result, nodes }
      this.upsert(kind, result.id, result)
      transaction.commit()
      this.changed()
      return result
    }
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
    if (kind === 'note') return this.removeNote(id)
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
    if (kind === 'canvas') {
      this.forgetRemovals((item) => item.canvasId === id)
      this.presence.forgetCanvas(id)
    }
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
      for (const canvas of this.list<Canvas>('canvas')) {
        const nodes = canvas.nodes.filter((n) => !closed.has(n.id))
        if (nodes.length !== canvas.nodes.length)
          this.upsert('canvas', canvas.id, { ...canvas, nodes })
      }
      for (const id of closed)
        for (const kind of ['window-size', 'window-read']) this.erase(kind, id)
      this.contents.removeComposers(closed)
      this.automation.removeWindows(runtimeId, [...closed])
    }
  }
  private forgetRemovals(matches: (item: RemovedCard) => boolean) {
    for (const [token, item] of this.removals) if (matches(item)) this.removals.delete(token)
  }
  removeCard(
    canvasId: string,
    nodeId: string,
    sessionId: string,
  ): CardRemovalResponse<Canvas> | undefined {
    if (isSystemCanvas(canvasId) || !this.access.hasSession(sessionId)) return
    const canvas = this.get<Canvas>('canvas', canvasId)
    if (!canvas) return
    const index = canvas.nodes.findIndex((node) => node.id === nodeId)
    if (index < 0) return { canvas, undo: null, lastReference: false }
    const node = canvas.nodes[index]!
    canvas.nodes.splice(index, 1)
    this.put('canvas', canvas)
    this.emit('unplace', canvasId, nodeId)
    const token = randomUUID(),
      expiresAt = Date.now() + CARD_REMOVAL_UNDO_MS
    this.removals.set(token, { canvasId, node, index, sessionId, expiresAt, restored: false })
    setTimeout(() => this.removals.delete(token), CARD_REMOVAL_UNDO_MS).unref()
    // Undo keeps a recoverable copy, but only live canvas references count here.
    // A terminal remains owned by its runtime even after its last canvas removal.
    // A note with no remaining cards stays in Notes.
    const lastReference =
      node.type === 'note' &&
      !this.list<Canvas>('canvas').some((canvas) =>
        canvas.nodes.some((current) => current.type === 'note' && current.id === node.id),
      )
    return {
      canvas,
      undo: { token, remainingMs: CARD_REMOVAL_UNDO_MS },
      lastReference,
    }
  }
  restoreCard(canvasId: string, token: string, sessionId: string): Canvas | undefined {
    const item = this.removals.get(token)
    if (
      !item ||
      item.canvasId !== canvasId ||
      item.sessionId !== sessionId ||
      item.expiresAt <= Date.now() ||
      !this.access.hasSession(sessionId)
    )
      return
    const canvas = this.get<Canvas>('canvas', canvasId)
    const node = item.node
    if (!canvas || !this.exists(node)) return
    if (item.restored) return canvas
    const existing = canvas.nodes.some((current) => current.id === node.id)
    if (!existing) {
      if (canvas.nodes.length >= MAX_CANVAS_ITEMS) throw new Error('Canvas contains too many items')
      canvas.nodes.splice(
        Math.min(item.index, canvas.nodes.length),
        0,
        isTerminalNode(node) ? { ...node, ...this.windowSize(node.id) } : node,
      )
      this.db
        .prepare("UPDATE documents SET body=? WHERE kind='canvas' AND id=?")
        .run(JSON.stringify(canvas), canvasId)
    }
    item.restored = true
    if (!existing) this.changed()
    return canvas
  }
  /** Whether what the card shows still exists. */
  exists({ type, id }: CanvasNode): boolean {
    if (type === 'terminal') return this.terminals.has(id)
    return type === 'asset' ? !!this.assets.get(id) : this.hasNote(id)
  }
  private changed(normalGeometryChanged = false) {
    this.revision++
    this.emit('change', normalGeometryChanged)
  }
  /** Tells every viewer that shared state changed. */
  publish(normalGeometryChanged = false) {
    this.changed(normalGeometryChanged)
  }
  /** The Assets these canvases show as cards, by id. */
  private cardAssets(canvases: Canvas[]) {
    const ids = new Set(
      canvases.flatMap((canvas) =>
        canvas.nodes.flatMap((node) => (node.type === 'asset' ? [node.id] : [])),
      ),
    )
    return new Map(this.assets.many([...ids]).map((asset) => [asset.id, asset]))
  }
  snapshot(): SharedState {
    const canvases = this.list<Canvas>('canvas')
    const assets = this.cardAssets(canvases)
    const notes = this.notes()
    const placed = new Set(
      canvases.flatMap((canvas) =>
        canvas.nodes.filter((node) => node.type === 'note').map((node) => node.id),
      ),
    )
    return {
      navigationOrder: this.navigationOrder(),
      settings: this.settings(),
      instanceId: this.instanceId,
      revision: this.revision,
      connections: this.list<Connection>('connection'),
      runtimes: this.list<Runtime>('runtime'),
      canvases: canvases.map((canvas) => this.canvasView(canvas, assets, notes)),
      unplacedNotes: [...notes.values()]
        .filter((note) => !placed.has(note.id))
        .map((note) => ({
          ...defaultNoteLayout,
          ...note,
          attachments: this.contents.attachments(note.id),
        })),
      overviewBackground: this.contents.canvasBackground('overview'),
      workingSetBackground: this.contents.canvasBackground('working-set'),
      windowSizes: Object.fromEntries(
        this.list<WindowSize & { id: string }>('window-size').map(({ id, width, height }) => [
          id,
          { width, height },
        ]),
      ),
      composers: Object.fromEntries(
        this.list<Composer>('composer').map((composer) => [
          composer.terminalId,
          this.contents.composerView(composer),
        ]),
      ),
      windowReads: Object.fromEntries(
        this.list<{ id: string; at: number }>('window-read').map(({ id, at }) => [id, at]),
      ),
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
  canvasView(
    canvas: Canvas,
    assets = this.cardAssets([canvas]),
    notes?: Map<string, Note>,
  ): CanvasView {
    return {
      ...canvas,
      nodes: canvas.nodes.flatMap((node): CanvasView['nodes'] => {
        if (node.type === 'asset') {
          const asset = assets.get(node.id)
          return asset ? [{ ...node, asset }] : []
        }
        if (node.type === 'note') {
          const note = notes ? notes.get(node.id) : this.note(node.id)
          return note ? [{ ...node, ...note, attachments: this.contents.attachments(node.id) }] : []
        }
        return [{ ...node, ...this.windowSize(node.id) }]
      }),
      background: this.contents.canvasBackground(canvas.id),
    }
  }
  /** Compare only edited geometry, then publish one committed layout snapshot. */
  applyLayout(id: string, changes: LayoutUpdate[]): Canvas | undefined {
    let normalGeometryChanged = false
    using transaction = this.begin()
    const canvas = this.get<Canvas>('canvas', id)
    if (!canvas) return
    const pending = new Map(changes.map((change) => [change.id, change]))
    if (pending.size !== changes.length) throw new Error('Duplicate layout node')
    for (const node of canvas.nodes) {
      const change = pending.get(node.id)
      if (!change) continue
      pending.delete(node.id)
      const terminal = isTerminalNode(node)
      const geometry = terminal ? { ...node, ...this.windowSize(node.id) } : node
      for (const field of layoutFields) {
        const expected = change.expected?.[field],
          value = change[field]
        if (expected !== undefined && geometry[field] !== expected && geometry[field] !== value)
          throw new LayoutConflict()
        if (value !== undefined) node[field] = value
      }
      if (terminal && (change.width !== undefined || change.height !== undefined)) {
        const { width = geometry.width, height = geometry.height } = change
        if (width !== geometry.width || height !== geometry.height) normalGeometryChanged = true
        this.setWindowSize(node.id, { width, height })
      }
    }
    if (pending.values().some((change) => change.expected)) throw new LayoutConflict()
    const result: Canvas = { ...canvasSchema.parse(canvas), id }
    this.db
      .prepare("UPDATE documents SET body=? WHERE kind='canvas' AND id=?")
      .run(JSON.stringify(result), id)
    transaction.commit()
    this.changed(normalGeometryChanged)
    return result
  }
  windowSize(id: string): WindowSize {
    const stored = this.get<WindowSize>('window-size', id)
    return stored ? { width: stored.width, height: stored.height } : { ...defaultWindowSize }
  }
  normalTerminalSize(id: string, reserved = 0) {
    return normalTerminalGrid(this.windowSize(id), this.settings().terminalCell, reserved)
  }
  setWindowSize(id: string, patch: Partial<WindowSize>) {
    const value = { id, ...this.windowSize(id), ...patch }
    this.upsert('window-size', id, value)
    // The owning canvas write publishes the combined geometry/layout snapshot.
  }
  note(id: string) {
    return this.get<Note>('note', id)
  }

  notes() {
    return new Map(this.list<Note>('note').map((note) => [note.id, note]))
  }

  /** Create the document and its first placement together. All other cards reference that id. */
  createNoteCard(canvas: Canvas, note: NoteNode) {
    using transaction = this.begin()
    const { id, type, x, y, width, height } = note
    const card = { id, type, x, y, width, height }
    const result = {
      ...canvasSchema.parse({ ...canvas, nodes: [...canvas.nodes, card] }),
      id: canvas.id,
    }
    this.upsert('note', id, noteDocument.parse(note))
    this.upsert('canvas', canvas.id, result)
    transaction.commit()
    this.changed()
    return result
  }

  private removeNote(id: string) {
    using transaction = this.begin()
    this.erase('note', id)
    this.contents.releaseAttachments(id)
    for (const canvas of this.list<Canvas>('canvas')) {
      const nodes = canvas.nodes.filter((node) => node.type !== 'note' || node.id !== id)
      if (nodes.length !== canvas.nodes.length)
        this.upsert('canvas', canvas.id, { ...canvas, nodes })
    }
    transaction.commit()
    this.changed()
  }

  addNodeReference(
    sourceCanvasId: string,
    nodeId: string,
    targetCanvasId: string,
    position: { x: number; y: number },
  ): { canvas: Canvas; added: boolean } {
    if (isSystemCanvas(sourceCanvasId) || isSystemCanvas(targetCanvasId))
      throw new Error('System canvases are read-only')
    const coordinates = nodeLayoutSchema.pick({ x: true, y: true }).parse(position)
    using transaction = this.begin()
    let added = false
    const source = this.get<Canvas>('canvas', sourceCanvasId),
      target = this.get<Canvas>('canvas', targetCanvasId)
    if (!source || !target) throw new Error('Canvas not found')
    const node = source.nodes.find((item) => item.id === nodeId)
    if (!node || node.type === 'terminal') throw new Error('Shareable card not found')
    if (node.type === 'asset' && !this.assets.get(node.id)) throw new Error('Asset not found')
    const canvas = target
    const existing = target.nodes.some((item) => item.id === node.id)
    if (!existing) {
      if (target.nodes.length >= MAX_CANVAS_ITEMS) throw new Error('Canvas contains too many items')
      target.nodes.push({ ...node, ...coordinates })
      this.db
        .prepare("UPDATE documents SET body=? WHERE kind='canvas' AND id=?")
        .run(JSON.stringify(target), targetCanvasId)
      added = true
    }
    transaction.commit()
    if (added) this.changed()
    return { canvas, added }
  }

  /** Shows an Asset on a custom canvas, once; a second request keeps the existing card. */
  addAssetCard(canvasId: string, assetId: string, position: { x: number; y: number }): Canvas {
    using transaction = this.begin()
    const canvas = this.get<Canvas>('canvas', canvasId)
    if (!canvas) throw new Error('Canvas not found')
    if (!this.assets.get(assetId)) throw new Error('Asset not found')
    this.placeAssetCard(canvas, assetId, position)
    transaction.commit()
    this.changed()
    return canvas
  }

  /**
   * Puts a card for an Asset on a custom canvas, unless it shows one already, inside the caller's
   * transaction.
   */
  placeAssetCard(canvas: Canvas, assetId: string, position: { x: number; y: number }) {
    const { x, y } = nodeLayoutSchema
      .pick({ x: true, y: true })
      .parse({ x: position.x, y: position.y })
    if (isSystemCanvas(canvas.id)) throw new Error('Canvas not found')
    if (canvas.nodes.some((node) => node.type === 'asset' && node.id === assetId)) return
    if (canvas.nodes.length >= MAX_CANVAS_ITEMS) throw new Error('Canvas contains too many items')
    canvas.nodes.push({ id: assetId, type: 'asset', x, y, ...assetCardSize })
    this.db
      .prepare("UPDATE documents SET body=? WHERE kind='canvas' AND id=?")
      .run(JSON.stringify(canvas), canvas.id)
  }

  hasNote(noteId: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM documents WHERE kind='note' AND id=?").get(noteId)
  }

  markWindowRead(id: string) {
    if (!this.terminal(id)) return
    const at = (this.lastRead = Math.max(Date.now(), this.lastRead + 1))
    this.upsert('window-read', id, { id, at })
    this.changed()
  }
  close() {
    this.emit('close')
    this.presence.close()
    this.removeAllListeners()
    this.db.close()
  }
}
