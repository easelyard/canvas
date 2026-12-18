import { serverTime } from './server-time.ts'
import { DEVICE_SCHEMA, Presence } from './presence.ts'
import { connectionIdentity, runtimeIdentity } from '../shared/connection-endpoint.ts'
import { isSystemCanvas, systemCanvases, MAX_CANVAS_ITEMS } from '../shared/system-canvases.ts'
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { hash, randomBytes, randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { idPattern, newId } from '../shared/ids.ts'
import { isRuntimeSession } from '../shared/runtime-settings.ts'
import { isRuntimeSocket } from '../shared/socket-path.ts'
import { defaultSettings, type GlobalSettings } from '../shared/settings.ts'
import { defaultWindowSize, normalTerminalGrid } from '../shared/window-size.ts'
import { cliSchema, settingsPatchSchema, settingsSchema, type SettingsPatch } from './settings.ts'
import { AssetRecords, ASSET_BLOB_OWNER, ASSET_SCHEMA } from './asset-records.ts'
import { AutomationRecords, AUTOMATION_SCHEMA } from './automation-records.ts'
import type { AutomationSummary } from '../shared/automation.ts'
import { safeFilename } from './assets.ts'
import { assetCardSize, type AssetSummary, type AssetView } from '../shared/assets.ts'
import { layoutFields, type LayoutUpdate, type LayoutGeometry } from '../shared/layout.ts'
import { getMimeType } from 'hono/utils/mime'
import { CARD_REMOVAL_UNDO_MS, type CardRemovalResponse } from '../shared/card-removal.ts'
import {
  orderedIds,
  type NavigationOrder,
  type NavigationOrderKind,
} from '../shared/navigation-order.ts'

export const connectionSchema = z
  .object({
    id: z.string().regex(idPattern('connection')).optional(),
    name: z.string().trim().min(1).max(100),
    transport: z.enum(['local', 'ssh', 'connect']),
    target: z.string().max(500).optional(),
    sshIdentityFile: z.string().max(1000).optional(),
    sshKnownHostsFile: z.string().max(1000).optional(),
    cli: cliSchema.partial().strict().optional(),
  })
  .strict()
  .refine((s) => s.transport !== 'ssh' || !!s.target?.trim(), 'SSH target is required')
export const runtimeInputSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    runtime: z.enum(['herdr', 'hc']),
    herdrSession: z.preprocess(
      (value) => (typeof value === 'string' && !value.trim() ? undefined : value),
      z
        .string()
        .trim()
        .refine(isRuntimeSession, 'Use letters, digits, dots, dashes or underscores')
        .optional(),
    ),
    herdrSocket: z.preprocess(
      (value) => (typeof value === 'string' && !value.trim() ? undefined : value),
      z.string().trim().max(1000).optional(),
    ),
  })
  .strict()
  .refine(({ runtime, herdrSocket }) => !herdrSocket || isRuntimeSocket(runtime, herdrSocket), {
    path: ['herdrSocket'],
    message: 'Use an absolute socket path or a named pipe',
  })
export type Connection = z.infer<typeof connectionSchema> & {
  id: string
}
export type Runtime = z.infer<typeof runtimeInputSchema> & { id: string; connectionId: string }
export type RuntimeConnection = Runtime & {
  connectionName: string
  transport: Connection['transport']
  target?: string
  sshIdentityFile?: string
  sshKnownHostsFile?: string
  cli?: Connection['cli']
}

/** The connection fields a joined runtime carries, as the connection record they came from. */
export function connectionOf(runtime: RuntimeConnection): Connection {
  return {
    id: runtime.connectionId,
    name: runtime.connectionName,
    transport: runtime.transport,
    ...(runtime.target !== undefined ? { target: runtime.target } : {}),
    ...(runtime.sshIdentityFile !== undefined ? { sshIdentityFile: runtime.sshIdentityFile } : {}),
    ...(runtime.sshKnownHostsFile !== undefined
      ? { sshKnownHostsFile: runtime.sshKnownHostsFile }
      : {}),
    ...(runtime.cli !== undefined ? { cli: runtime.cli } : {}),
  }
}
export function connectionRuntime(connection: Connection, runtime: Runtime): RuntimeConnection {
  if (runtime.connectionId !== connection.id) throw new Error('Runtime not found')
  return {
    ...runtime,
    connectionName: connection.name,
    transport: connection.transport,
    target: connection.target,
    sshIdentityFile: connection.sshIdentityFile,
    sshKnownHostsFile: connection.sshKnownHostsFile,
    cli: connection.cli,
  }
}

export interface ResolvedRuntime {
  connection: Connection
  runtime: RuntimeConnection
}

/** The Connection a joined record belongs to: a runtime names its owner, never itself. */
export const connectionIdOf = (connection: Connection | RuntimeConnection): string =>
  'connectionId' in connection ? connection.connectionId : connection.id

export function connectionKey(connection: Connection | RuntimeConnection): string {
  const runtime = 'connectionId' in connection
  return JSON.stringify([
    connectionIdOf(connection),
    ...Object.values(connectionIdentity(connection)),
    ...(runtime
      ? [
          connection.id,
          connection.runtime,
          connection.herdrSession || null,
          connection.herdrSocket || null,
        ]
      : []),
  ])
}
export const nodeLayoutSchema = z
  .object({
    id: z.string().min(1).max(150),
    x: z.number().finite().min(-1e7).max(1e7),
    y: z.number().finite().min(-1e7).max(1e7),
    width: z.number().min(240).max(4000),
    height: z.number().min(160).max(3000),
  })
  .strict()
export const terminalNodeSchema = nodeLayoutSchema
  .extend({
    type: z.literal('terminal'),
    id: z.string().regex(idPattern('terminal')),
    runtimeId: z.string().regex(idPattern('runtime')),
    spaceId: z.string().max(300),
    windowId: z.string().max(300),
  })
  .strict()
export const noteColorSchema = z.enum(['yellow', 'blue', 'green', 'pink', 'neutral'])
const noteCardSchema = nodeLayoutSchema.extend({
  type: z.literal('note'),
  id: z.string().regex(idPattern('note')),
})
export const noteNodeSchema = noteCardSchema.extend({
  title: z.string().max(200).default(''),
  content: z.string().max(200_000).default(''),
  color: noteColorSchema.default('yellow'),
})
const noteDocument = noteNodeSchema
  .pick({ id: true, title: true, content: true, color: true })
  .strip()
type Note = z.infer<typeof noteDocument>
export const defaultNoteLayout = { type: 'note' as const, x: 80, y: 80, width: 320, height: 240 }
/** A card showing one Asset; every canvas may show any Asset. */
export const assetNodeSchema = nodeLayoutSchema
  .extend({
    type: z.literal('asset'),
    id: z.string().regex(idPattern('asset')),
  })
  .strict()
export const itemSchema = z.discriminatedUnion('type', [
  terminalNodeSchema,
  noteCardSchema,
  assetNodeSchema,
])
export type TerminalNode = z.infer<typeof terminalNodeSchema>
export type NoteNode = z.infer<typeof noteNodeSchema>
export type AssetNode = z.infer<typeof assetNodeSchema>
export type CanvasNode = z.infer<typeof itemSchema>
export type Attachment = {
  id: string
  filename: string
  size: number
  /** The SHA-256 of its content, which names the blob. */
  hash: string
  mime: string
  createdAt: number
  originPreview?: boolean
}
/** Connection provenance stays server-side; browsers receive only the capability. */
export interface FileOrigin {
  connectionId: string
  connectionKey: string
  path: string
}
export type AssetNodeView = AssetNode & { asset: AssetView }
export type NoteNodeView = NoteNode & { attachments: Attachment[] }
/**
 * A staged download's terminal, and how its file was read there: by `canvas open` (the CLI) or a
 * scan's open. An Asset made from it belongs to that terminal and records it as its provenance.
 */
export interface StagedFrom extends ComposerTarget {
  kind: 'cli' | 'scan'
  /** The connection's and window's names when the file was read. */
  connection: string
  window?: string
}
/** Who owns an uploaded attachment: a note, a composer, or (staged) a download. */
export type AttachmentContext = { origin?: FileOrigin } & (
  { noteId: string } | { composer: ComposerTarget } | { staged: StagedFrom }
)
/** Stored content under a filename, as a pasted file names it. */
export interface StoredFile {
  hash: string
  filename: string
}
export interface ComposerTarget {
  runtimeId: string
  windowId: string
}
/** A terminal's draft: a note owned by its native window instead of a canvas. */
export interface Composer extends ComposerTarget {
  id: string
  content: string
  version: number
}
export type ComposerView = Composer & { attachments: Attachment[] }
export const composerKey = (target: ComposerTarget) => `${target.runtimeId}/${target.windowId}`
export const isTerminalNode = (node: CanvasNode): node is TerminalNode => node.type === 'terminal'
export const canvasSchema = z
  .object({
    id: z.string().regex(idPattern('canvas')).optional(),
    name: z.string().trim().min(1).max(100),
    nodes: z
      .array(itemSchema)
      .max(MAX_CANVAS_ITEMS)
      .refine(
        (nodes) => new Set(nodes.map((node) => node.id)).size === nodes.length,
        'Duplicate card id',
      )
      .default([]),
    snapToGrid: z.boolean().optional(),
  })
  .strict()
export type Canvas = z.infer<typeof canvasSchema> & { id: string }
export type CanvasBackground = { url: string; opacity: number }
export type CanvasView = Omit<Canvas, 'nodes'> & {
  nodes: Array<TerminalNode | AssetNodeView | NoteNodeView>
  background: CanvasBackground | null
}
export type WindowSize = { width: number; height: number }
interface RemovedCard {
  canvasId: string
  node: CanvasNode
  index: number
  sessionId: string
  expiresAt: number
  connectionKey?: string
  restored: boolean
  timer: ReturnType<typeof setTimeout>
}
export type SharedState = {
  navigationOrder: NavigationOrder
  settings: GlobalSettings
  instanceId: string
  revision: number
  connections: Connection[]
  runtimes: Runtime[]
  canvases: CanvasView[]
  unplacedNotes: NoteNodeView[]
  overviewBackground: CanvasBackground | null
  workingSetBackground: CanvasBackground | null
  windowSizes: Record<string, WindowSize>
  composers: Record<string, ComposerView>
  windowReads: Record<string, number>
  /** Assets are listed a page at a time; every viewer holds only this. */
  assets: AssetSummary
  /** What every viewer must know of automation: takeovers, kept windows and prompts. */
  automation: AutomationSummary
}
export class LayoutConflict extends Error {}

const credentialHash = (value: string) => hash('sha256', value)

export class Store extends EventEmitter {
  db: DatabaseSync
  readonly presence: Presence
  readonly instanceId = randomUUID()
  revision = 0
  private removals = new Map<string, RemovedCard>()
  readonly assets: AssetRecords
  readonly automation: AutomationRecords
  /** Windows recently closed through Canvas; late draft or read writes must not recreate their records. */
  private closedWindows = new Map<string, number>()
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
        'CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, expires INTEGER)',
        'CREATE TABLE IF NOT EXISTS connection_tokens (connection_id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE)',
        'CREATE TABLE IF NOT EXISTS pairing_codes (connection_id TEXT PRIMARY KEY, code_hash TEXT NOT NULL UNIQUE, expires INTEGER NOT NULL)',
        // Every stored byte is a content-addressed blob; owners reference its hash.
        'CREATE TABLE IF NOT EXISTS blobs (hash TEXT PRIMARY KEY, size INTEGER NOT NULL CHECK(size >= 0), created_at INTEGER NOT NULL)',
        "CREATE TABLE IF NOT EXISTS canvas_backgrounds (canvas_id TEXT PRIMARY KEY, image_id TEXT NOT NULL UNIQUE, opacity REAL NOT NULL CHECK(opacity >= 0 AND opacity <= 1), blob_hash TEXT NOT NULL REFERENCES blobs(hash), document_kind TEXT NOT NULL DEFAULT 'canvas' CHECK(document_kind = 'canvas'), FOREIGN KEY(document_kind, canvas_id) REFERENCES documents(kind, id) ON DELETE CASCADE)",
        'CREATE TABLE IF NOT EXISTS attachments (id TEXT PRIMARY KEY, filename TEXT NOT NULL, blob_hash TEXT NOT NULL REFERENCES blobs(hash), created_at INTEGER NOT NULL)',
        'CREATE INDEX IF NOT EXISTS attachments_blob ON attachments(blob_hash)',
        'CREATE TABLE IF NOT EXISTS note_attachments (note_id TEXT NOT NULL, attachment_id TEXT NOT NULL REFERENCES attachments(id) ON DELETE CASCADE, PRIMARY KEY(note_id,attachment_id))',
        'CREATE INDEX IF NOT EXISTS note_attachments_attachment ON note_attachments(attachment_id)',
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
    this.assets = new AssetRecords(this)
    this.automation = new AutomationRecords(this)
    this.presence = new Presence(this)
    this.lastRead =
      Number(
        this.db
          .prepare(
            "SELECT max(json_extract(body,'$.at')) AS at FROM documents WHERE kind='window-read'",
          )
          .get()?.at,
      ) || 0
  }
  /** A write transaction: rolled back when its scope ends, unless committed first. */
  begin() {
    this.db.exec('BEGIN IMMEDIATE')
    let open = true
    return {
      commit: () => {
        this.db.exec('COMMIT')
        open = false
      },
      [Symbol.dispose]: () => {
        if (open) this.db.exec('ROLLBACK')
      },
    }
  }
  private upsert(kind: string, id: string, value: unknown) {
    this.db
      .prepare(
        'INSERT INTO documents(kind,id,body) VALUES(?,?,?) ON CONFLICT(kind,id) DO UPDATE SET body=excluded.body',
      )
      .run(kind, id, JSON.stringify(value))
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
  /** Native window numbers may be reused. A public id lasts for one window's lifetime. */
  terminalId(runtimeId: string, windowId: string, boot?: string): string {
    const live = this.db
      .prepare(
        'SELECT id FROM automation_terminals WHERE runtime_id=? AND window_id=? AND retired_at IS NULL',
      )
      .get(runtimeId, windowId)
    if (live) return String(live.id)
    const { connection } = this.requireRuntime(runtimeId)
    let id: string
    do id = newId('terminal', randomBytes(12))
    while (this.db.prepare('SELECT 1 FROM automation_terminals WHERE id=?').get(id))
    this.db
      .prepare(
        'INSERT INTO automation_terminals(id,connection_id,runtime_id,window_id,boot,issued_at) VALUES(?,?,?,?,?,?)',
      )
      .run(id, connection.id, runtimeId, windowId, boot ?? '', serverTime())
    return id
  }
  /** Historical ids stay inert even after the native number is reused. */
  terminal(id: string) {
    const row = this.db
      .prepare(
        'SELECT runtime_id, window_id FROM automation_terminals WHERE id=? AND retired_at IS NULL',
      )
      .get(id)
    return row ? { runtimeId: String(row.runtime_id), windowId: String(row.window_id) } : undefined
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
        return isTerminalNode(node)
          ? { ...node, ...this.windowSize(node.runtimeId, node.windowId) }
          : node
      })
      result = { ...result, nodes }
      this.upsert(kind, result.id, result)
      transaction.commit()
      this.changed()
      return result
    }
    const previous =
      kind === 'connection' ? this.get<Connection>('connection', result.id) : undefined
    this.upsert(kind, result.id, result)
    if (kind === 'connection') {
      const key = connectionKey(result as unknown as Connection)
      this.cancelRemovals(
        (item) =>
          item.node.type === 'terminal' &&
          this.resolveRuntime(item.node.runtimeId)?.connection.id === result.id &&
          item.connectionKey !== key,
      )
      // Pointed elsewhere, the connection is another machine: its windows' ids name others there.
      if (previous && connectionKey(previous) !== key) {
        this.revokeConnectionCredentials(result.id)
        this.automation.removeConnection(result.id, 'changed')
      }
    }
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
    this.upsert('runtime', runtime.id, runtime)
    if (runtimeIdentity(previous) !== runtimeIdentity(runtime)) {
      // Pointed elsewhere, the runtime is another terminal server: restored cards would name
      // windows of the old one, and nothing that held its windows may carry over.
      this.cancelRemovals(
        (item) => item.node.type === 'terminal' && item.node.runtimeId === runtime.id,
      )
      this.automation.removeRuntime(runtime.id, 'runtime-changed')
    }
    this.changed()
    return runtime
  }
  remove(kind: string, id: string) {
    if (kind === 'note') return this.removeNote(id)
    if (kind === 'connection') {
      this.revokeConnectionCredentials(id)
      const runtimes = this.list<Runtime>('runtime').filter(
        (runtime) => runtime.connectionId === id,
      )
      // End all sessions with the machine's reason before removing its runtimes.
      this.automation.removeConnection(id)
      for (const runtime of runtimes) this.remove('runtime', runtime.id)
      for (const key of this.closedWindows.keys())
        if (runtimes.some((runtime) => key.startsWith(`${runtime.id}/`)))
          this.closedWindows.delete(key)
    }
    if (kind === 'runtime') {
      this.db
        .prepare(
          "DELETE FROM documents WHERE kind IN ('window-size','window-read') AND substr(id,1,?)=?",
        )
        .run(id.length + 1, `${id}/`)
      this.removeComposers((composer) => composer.runtimeId === id)
      this.automation.removeRuntime(id)
      using transaction = this.begin()
      const update = this.db.prepare("UPDATE documents SET body=? WHERE kind='canvas' AND id=?")
      for (const canvas of this.list<Canvas>('canvas')) {
        const nodes = canvas.nodes.filter(
          (node) => node.type !== 'terminal' || node.runtimeId !== id,
        )
        if (nodes.length !== canvas.nodes.length)
          update.run(JSON.stringify({ ...canvas, nodes }), canvas.id)
      }
      transaction.commit()
      this.cancelRemovals((item) => item.node.type === 'terminal' && item.node.runtimeId === id)
    }
    this.db.prepare('DELETE FROM documents WHERE kind=? AND id=?').run(kind, id)
    this.cancelRemovals(
      (item) =>
        (kind === 'canvas' && item.canvasId === id) ||
        (kind === 'connection' &&
          item.node.type === 'terminal' &&
          this.resolveRuntime(item.node.runtimeId)?.connection.id === id),
    )
    if (kind === 'canvas') this.presence.forgetCanvas(id)
    this.changed()
  }
  /** Publish all references of successfully closed native windows as one change. */
  /** Windows of one runtime went away: their cards, sizes, reads, drafts and files go too. */
  removeWindowReferences(runtime: RuntimeConnection, windowIds: readonly string[]) {
    const connection = this.get<Connection>('connection', runtime.connectionId)
    const current = this.resolveRuntime(runtime.id)?.runtime
    if (
      !connection ||
      !current ||
      connectionKey(connection) !== connectionKey(connectionOf(runtime)) ||
      connectionKey(current) !== connectionKey(runtime)
    )
      return
    const closed = new Set(windowIds)
    if (!closed.size) return
    let changed = false
    using transaction = this.begin()
    const update = this.db.prepare("UPDATE documents SET body=? WHERE kind='canvas' AND id=?")
    for (const canvas of this.list<Canvas>('canvas')) {
      const nodes = canvas.nodes.filter(
        (node) =>
          !isTerminalNode(node) || node.runtimeId !== runtime.id || !closed.has(node.windowId),
      )
      if (nodes.length === canvas.nodes.length) continue
      update.run(JSON.stringify({ ...canvas, nodes }), canvas.id)
      changed = true
    }
    const removeWindow = this.db.prepare(
      "DELETE FROM documents WHERE kind IN ('window-size','window-read') AND id=?",
    )
    for (const windowId of closed)
      changed = !!removeWindow.run(`${runtime.id}/${windowId}`).changes || changed
    changed =
      this.removeComposers(
        (composer) => composer.runtimeId === runtime.id && closed.has(composer.windowId),
      ) || changed
    changed = this.automation.removeWindows(runtime.id, [...closed]) || changed
    // Native IDs may be reused later; the guard only outlives in-flight browser writes.
    const until = Date.now() + 120_000
    for (const windowId of closed)
      this.closedWindows.set(composerKey({ runtimeId: runtime.id, windowId }), until)
    transaction.commit()
    this.cancelRemovals(
      (item) =>
        item.node.type === 'terminal' &&
        item.node.runtimeId === runtime.id &&
        closed.has(item.node.windowId),
    )
    if (changed) this.changed()
  }
  /** Update placements only from a snapshot of the same endpoint and workspace revision. */
  reconcileWindowReferences(
    runtime: RuntimeConnection,
    present: ReadonlyMap<string, string>,
    revision: number,
  ): boolean {
    const connection = this.get<Connection>('connection', runtime.connectionId),
      current = this.resolveRuntime(runtime.id)?.runtime
    if (
      this.revision !== revision ||
      !connection ||
      !current ||
      connectionKey(connection) !== connectionKey(connectionOf(runtime)) ||
      connectionKey(current) !== connectionKey(runtime)
    )
      return false
    const missing = new Set<string>()
    let changed = false
    for (const canvas of this.list<Canvas>('canvas')) {
      let updated = false
      for (const node of canvas.nodes) {
        if (!isTerminalNode(node) || node.runtimeId !== runtime.id) continue
        const id = present.get(node.windowId)
        if (!id) missing.add(node.windowId)
        else if (node.id !== id) {
          // A restarted runtime can reuse the native number. Keep the layout, never the old id.
          node.id = id
          updated = true
        }
      }
      if (updated) {
        this.upsert('canvas', canvas.id, canvas)
        changed = true
      }
    }
    this.removeWindowReferences(runtime, [...missing])
    if (changed && this.revision === revision) this.changed()
    return true
  }
  private cancelRemovals(matches: (item: RemovedCard) => boolean) {
    for (const [token, item] of this.removals)
      if (matches(item)) {
        clearTimeout(item.timer)
        this.removals.delete(token)
      }
  }
  removeCard(
    canvasId: string,
    nodeId: string,
    sessionId: string,
  ): CardRemovalResponse<Canvas> | undefined {
    if (isSystemCanvas(canvasId) || !this.hasSession(sessionId)) return
    const canvas = this.get<Canvas>('canvas', canvasId)
    if (!canvas) return
    const index = canvas.nodes.findIndex((node) => node.id === nodeId)
    if (index < 0) return { canvas, undo: null, lastReference: false }
    const node = canvas.nodes[index]!,
      token = randomUUID(),
      expiresAt = Date.now() + CARD_REMOVAL_UNDO_MS
    const ownerConnection =
      node.type === 'terminal' ? this.resolveRuntime(node.runtimeId)?.connection : undefined
    const timer = setTimeout(() => this.removals.delete(token), CARD_REMOVAL_UNDO_MS)
    timer.unref()
    this.removals.set(token, {
      canvasId,
      node,
      index,
      sessionId,
      expiresAt,
      timer,
      restored: false,
      ...(ownerConnection ? { connectionKey: connectionKey(ownerConnection) } : {}),
    })
    canvas.nodes.splice(index, 1)
    try {
      this.put('canvas', canvas)
      this.emit('unplace', canvasId, nodeId)
    } catch (error) {
      clearTimeout(timer)
      this.removals.delete(token)
      throw error
    }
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
      undo: { token, remainingMs: Math.max(0, expiresAt - Date.now()) },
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
      !this.hasSession(sessionId)
    )
      return
    const canvas = this.get<Canvas>('canvas', canvasId)
    if (!canvas || isSystemCanvas(canvasId)) return
    if (item.restored) return canvas
    const node = item.node
    if (node.type === 'terminal') {
      const ownerConnection = this.resolveRuntime(node.runtimeId)?.connection
      if (
        !ownerConnection ||
        connectionKey(ownerConnection) !== item.connectionKey ||
        !this.terminal(node.id)
      )
        return
    } else if (node.type === 'asset' && !this.assets.get(node.id)) return
    const existing = canvas.nodes.some((current) => current.id === node.id)
    if (!existing) {
      if (canvas.nodes.length >= MAX_CANVAS_ITEMS) throw new Error('Canvas contains too many items')
      canvas.nodes.splice(
        Math.min(item.index, canvas.nodes.length),
        0,
        isTerminalNode(node)
          ? { ...node, ...this.windowSize(node.runtimeId, node.windowId) }
          : node,
      )
      this.db
        .prepare("UPDATE documents SET body=? WHERE kind='canvas' AND id=?")
        .run(JSON.stringify(canvas), canvasId)
    }
    item.restored = true
    if (!existing) this.changed()
    return canvas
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
          attachments: this.noteAttachments(note.id),
        })),
      overviewBackground: this.canvasView(this.get<Canvas>('canvas', 'overview')!).background,
      workingSetBackground: this.canvasView(this.get<Canvas>('canvas', 'working-set')!).background,
      windowSizes: Object.fromEntries(
        this.list<WindowSize & { id: string }>('window-size').map(({ id, width, height }) => [
          id,
          { width, height },
        ]),
      ),
      composers: Object.fromEntries(
        this.list<Composer>('composer').map((composer) => [
          composerKey(composer),
          this.composerView(composer),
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
    const background = this.db
      .prepare('SELECT image_id, opacity FROM canvas_backgrounds WHERE canvas_id=?')
      .get(canvas.id)
    return {
      ...canvas,
      nodes: canvas.nodes.flatMap((node): CanvasView['nodes'] => {
        if (node.type === 'asset') {
          const asset = assets.get(node.id)
          return asset ? [{ ...node, asset }] : []
        }
        if (node.type === 'note') {
          const note = notes ? notes.get(node.id) : this.note(node.id)
          return note ? [{ ...node, ...note, attachments: this.noteAttachments(node.id) }] : []
        }
        return [{ ...node, ...this.windowSize(node.runtimeId, node.windowId) }]
      }),
      background: background
        ? {
            url: `/api/backgrounds/${String(background.image_id)}`,
            opacity: Number(background.opacity),
          }
        : null,
    }
  }
  /** Compare only edited geometry, then publish one committed layout snapshot. */
  applyLayout(id: string, changes: LayoutUpdate[]): Canvas | undefined {
    let normalGeometryChanged = false
    using transaction = this.begin()
    const canvas = this.get<Canvas>('canvas', id)
    if (!canvas) {
      return
    }
    const byId = new Map(changes.map((change) => [change.id, change]))
    if (byId.size !== changes.length) throw new Error('Duplicate layout node')
    const sizes = new Map<string, Partial<WindowSize>>()
    for (const change of changes) {
      const node = canvas.nodes.find((node) => node.id === change.id)
      if (!node) {
        if (change.expected) throw new LayoutConflict()
        else continue
      }
      const geometry = isTerminalNode(node)
        ? { ...node, ...this.windowSize(node.runtimeId, node.windowId) }
        : node
      for (const field of layoutFields) {
        if (
          change.expected?.[field] !== undefined &&
          geometry[field] !== change.expected[field] &&
          geometry[field] !== change[field]
        )
          throw new LayoutConflict()
      }
      if (isTerminalNode(node)) {
        const key = `${node.runtimeId}/${node.windowId}`,
          patch = sizes.get(key) || {}
        for (const field of ['width', 'height'] as const)
          if (change[field] !== undefined) {
            if (patch[field] !== undefined && patch[field] !== change[field])
              throw new LayoutConflict()
            patch[field] = change[field]
          }
        sizes.set(key, patch)
      }
    }
    const nodes = canvas.nodes.map((node) => {
      const patch = byId.get(node.id)
      if (!patch) return node
      const geometry: Partial<LayoutGeometry> = {}
      for (const field of layoutFields)
        if (patch[field] !== undefined) geometry[field] = patch[field]
      return { ...node, ...geometry }
    })
    const result: Canvas = { ...canvasSchema.parse({ ...canvas, nodes }), id }
    for (const [key, patch] of sizes)
      if (Object.keys(patch).length) {
        const node = canvas.nodes.find(
          (node) => isTerminalNode(node) && `${node.runtimeId}/${node.windowId}` === key,
        )! as TerminalNode
        const previous = this.windowSize(node.runtimeId, node.windowId)
        if (
          (patch.width !== undefined && patch.width !== previous.width) ||
          (patch.height !== undefined && patch.height !== previous.height)
        )
          normalGeometryChanged = true
        this.setWindowSize(node.runtimeId, node.windowId, patch)
      }
    this.db
      .prepare("UPDATE documents SET body=? WHERE kind='canvas' AND id=?")
      .run(JSON.stringify(result), id)
    transaction.commit()
    this.changed(normalGeometryChanged)
    return result
  }
  windowSize(runtimeId: string, windowId: string): WindowSize {
    const stored = this.get<WindowSize>('window-size', `${runtimeId}/${windowId}`)
    return stored ? { width: stored.width, height: stored.height } : { ...defaultWindowSize }
  }
  normalTerminalSize(runtimeId: string, windowId: string, reservedHeight = 0) {
    const size = this.windowSize(runtimeId, windowId)
    return normalTerminalGrid(
      { ...size, height: size.height - reservedHeight },
      this.settings().terminalCell,
    )
  }
  setWindowSize(runtimeId: string, windowId: string, patch: Partial<WindowSize>) {
    const id = `${runtimeId}/${windowId}`
    const value = { id, ...this.windowSize(runtimeId, windowId), ...patch }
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
    this.db.prepare("DELETE FROM documents WHERE kind='note' AND id=?").run(id)
    this.db.prepare('DELETE FROM note_attachments WHERE note_id=?').run(id)
    for (const canvas of this.list<Canvas>('canvas')) {
      const nodes = canvas.nodes.filter((node) => node.type !== 'note' || node.id !== id)
      if (nodes.length !== canvas.nodes.length)
        this.upsert('canvas', canvas.id, { ...canvas, nodes })
    }
    transaction.commit()
    this.cancelRemovals((item) => item.node.type === 'note' && item.node.id === id)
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
    const connection = this.get<Canvas>('canvas', sourceCanvasId),
      target = this.get<Canvas>('canvas', targetCanvasId)
    if (!connection || !target) throw new Error('Canvas not found')
    const node = connection.nodes.find((item) => item.id === nodeId)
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

  /** Records an attachment with its owning note or composer; false once that owner is gone. */
  commitAttachment(attachment: Attachment, context: AttachmentContext): boolean {
    if ('staged' in context) return false
    using transaction = this.begin()
    let owner: string
    if ('composer' in context) {
      if (!this.acceptsWindow(context.composer)) return false
      owner = this.ensureComposer(context.composer).id
    } else {
      if (this.noteHeld(context.noteId) || !this.hasNote(context.noteId)) return false
      owner = context.noteId
    }
    this.db
      .prepare('INSERT INTO attachments(id,filename,blob_hash,created_at) VALUES(?,?,?,?)')
      .run(attachment.id, attachment.filename, attachment.hash, attachment.createdAt)
    this.db
      .prepare('INSERT INTO note_attachments(note_id,attachment_id) VALUES(?,?)')
      .run(owner, attachment.id)
    transaction.commit()
    this.changed()
    return true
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

  noteHeld(id: string) {
    return this.automation.edits.some(
      (item) => item.kind === 'note' && item.id === id && item.active,
    )
  }
  hasNote(noteId: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM documents WHERE kind='note' AND id=?").get(noteId)
  }

  /** New attachments of stored content, without copying bytes; undefined if some content is gone. */
  private referenceFiles(owner: string, files: readonly StoredFile[]): Attachment[] | undefined {
    if (files.some((file) => !this.hasBlob(file.hash))) return
    const insert = this.db.prepare(
      'INSERT INTO attachments(id,filename,blob_hash,created_at) VALUES(?,?,?,?)',
    )
    const link = this.db.prepare('INSERT INTO note_attachments(note_id,attachment_id) VALUES(?,?)')
    return files.map((file) => {
      const id = randomUUID()
      insert.run(id, safeFilename(file.filename), file.hash, Date.now())
      link.run(owner, id)
      return this.attachment(id)!
    })
  }

  referenceNoteFiles(noteId: string, files: readonly StoredFile[]): Attachment[] | undefined {
    using transaction = this.begin()
    if (!this.hasNote(noteId)) return
    const assets = this.referenceFiles(noteId, files)
    if (!assets) return
    transaction.commit()
    this.changed()
    return assets
  }

  /** Window-owned records need their connection and a window that Canvas has not closed. */
  acceptsWindow(target: ComposerTarget): boolean {
    const key = composerKey(target),
      closedUntil = this.closedWindows.get(key)
    if (closedUntil !== undefined && closedUntil <= Date.now()) this.closedWindows.delete(key)
    return !!this.resolveRuntime(target.runtimeId) && !(closedUntil! > Date.now())
  }
  /** Records when a window's read focus starts; strictly increasing, so order survives equal or rewound clocks. */
  markWindowRead(connection: RuntimeConnection, windowId: string) {
    const current = this.resolveRuntime(connection.id)?.runtime
    if (
      !current ||
      connectionKey(current) !== connectionKey(connection) ||
      !this.acceptsWindow({ runtimeId: connection.id, windowId })
    )
      return
    const id = `${connection.id}/${windowId}`,
      at = (this.lastRead = Math.max(Date.now(), this.lastRead + 1))
    this.upsert('window-read', id, { id, at })
    this.changed()
  }
  composer(target: ComposerTarget): Composer | undefined {
    return this.get<Composer>('composer', composerKey(target))
  }
  /** The stored draft, or the empty one of a window that has none. */
  currentComposer(target: ComposerTarget): ComposerView {
    return this.composerView(
      this.composer(target) ?? { id: '', ...target, content: '', version: 0 },
    )
  }
  composerView(composer: Composer): ComposerView {
    return { ...composer, attachments: this.noteAttachments(composer.id) }
  }
  /** Callers own the transaction; the document is created only when content or files need an owner. */
  private ensureComposer(target: ComposerTarget): Composer {
    const existing = this.composer(target)
    if (existing) return existing
    const composer: Composer = {
      id: randomUUID(),
      runtimeId: target.runtimeId,
      windowId: target.windowId,
      content: '',
      version: 0,
    }
    this.writeComposer(composer)
    return composer
  }
  private writeComposer(composer: Composer) {
    this.upsert('composer', composerKey(composer), composer)
  }
  /** An empty draft without retained files has nothing left to own. */
  private releaseEmptyComposer(composer: Composer): boolean {
    if (
      composer.content ||
      this.db.prepare('SELECT 1 FROM note_attachments WHERE note_id=?').get(composer.id)
    )
      return false
    this.db
      .prepare("DELETE FROM documents WHERE kind='composer' AND id=?")
      .run(composerKey(composer))
    return true
  }
  private removeComposers(matches: (composer: Composer) => boolean): boolean {
    let removed = false
    for (const composer of this.list<Composer>('composer')) {
      if (!matches(composer)) continue
      this.db.prepare('DELETE FROM note_attachments WHERE note_id=?').run(composer.id)
      this.db
        .prepare("DELETE FROM documents WHERE kind='composer' AND id=?")
        .run(composerKey(composer))
      removed = true
    }
    return removed
  }
  updateComposer(target: ComposerTarget, content: string): ComposerView {
    using transaction = this.begin()
    let composer: Composer
    if (!this.acceptsWindow(target)) throw new Error('Window not found')
    const current = this.composer(target)
    if (current?.content === content || (!current && !content)) {
      return this.currentComposer(target)
    }
    composer = {
      ...(current ?? { id: randomUUID(), ...target, version: 0 }),
      content,
      version: (current?.version ?? 0) + 1,
    }
    this.writeComposer(composer)
    if (this.releaseEmptyComposer(composer)) composer = { ...composer, id: '' }
    transaction.commit()
    this.changed()
    return this.composerView(composer)
  }
  referenceComposerFiles(
    target: ComposerTarget,
    files: readonly StoredFile[],
  ): Attachment[] | undefined {
    using transaction = this.begin()
    if (!this.acceptsWindow(target)) return
    const assets = this.referenceFiles(this.ensureComposer(target).id, files)
    if (!assets) return
    transaction.commit()
    this.changed()
    return assets
  }
  noteAttachments(noteId: string): Attachment[] {
    return this.db
      .prepare(
        'SELECT f.*, b.size FROM attachments f JOIN blobs b ON b.hash=f.blob_hash JOIN note_attachments n ON n.attachment_id=f.id WHERE n.note_id=? ORDER BY f.rowid',
      )
      .all(noteId)
      .map((row) => this.attachmentFromRow(row))
  }

  private assetNoteIds(assetId: string): Set<string> {
    return new Set(
      this.db
        .prepare('SELECT note_id FROM note_attachments WHERE attachment_id=?')
        .all(assetId)
        .map((row) => String(row.note_id)),
    )
  }
  private nodeReferencesAsset(node: CanvasNode, noteIds: Set<string>): boolean {
    return node.type === 'note' && noteIds.has(node.id)
  }

  attachment(id: string): Attachment | undefined {
    const row = this.db
      .prepare(
        'SELECT f.*, b.size FROM attachments f JOIN blobs b ON b.hash=f.blob_hash WHERE f.id=?',
      )
      .get(id)
    return row ? this.attachmentFromRow(row) : undefined
  }

  attachmentForCanvas(id: string, canvasId: string): Attachment | undefined {
    const canvas = this.get<Canvas>('canvas', canvasId)
    const owners = this.assetNoteIds(id)
    return canvas?.nodes.some((node) => this.nodeReferencesAsset(node, owners))
      ? this.attachment(id)
      : undefined
  }

  private attachmentFromRow(row: Record<string, unknown>): Attachment {
    return {
      id: String(row.id),
      filename: String(row.filename),
      size: Number(row.size),
      hash: String(row.blob_hash),
      mime: getMimeType(String(row.filename)) || 'application/octet-stream',
      createdAt: Number(row.created_at),
    }
  }

  attachmentIds(): string[] {
    return this.db
      .prepare('SELECT id FROM attachments')
      .all()
      .map((row) => String(row.id))
  }

  attachmentReferenced(id: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM note_attachments WHERE attachment_id=?').get(id)
  }

  removeAttachmentIfUnreferenced(id: string): boolean {
    if (this.attachmentReferenced(id)) return false
    return this.db.prepare('DELETE FROM attachments WHERE id=?').run(id).changes > 0
  }

  setCanvasBackground(canvasId: string, hash: string, opacity: number) {
    this.db
      .prepare(
        'INSERT INTO canvas_backgrounds(canvas_id,image_id,opacity,blob_hash) VALUES(?,?,?,?) ON CONFLICT(canvas_id) DO UPDATE SET image_id=excluded.image_id, opacity=excluded.opacity, blob_hash=excluded.blob_hash',
      )
      .run(canvasId, randomUUID(), opacity, hash)
    this.changed()
  }
  setCanvasBackgroundOpacity(canvasId: string, opacity: number) {
    this.db
      .prepare('UPDATE canvas_backgrounds SET opacity=? WHERE canvas_id=?')
      .run(opacity, canvasId)
    this.changed()
  }
  removeCanvasBackground(canvasId: string) {
    this.db.prepare('DELETE FROM canvas_backgrounds WHERE canvas_id=?').run(canvasId)
    this.changed()
  }
  getBackground(imageId: string): { hash: string; size: number } | undefined {
    const row = this.db
      .prepare(
        'SELECT b.hash, b.size FROM canvas_backgrounds c JOIN blobs b ON b.hash=c.blob_hash WHERE c.image_id=?',
      )
      .get(imageId)
    return row ? { hash: String(row.hash), size: Number(row.size) } : undefined
  }
  /** Records stored content; its owner is recorded next, under the same blob lock. */
  recordBlob(hash: string, size: number) {
    this.db
      .prepare('INSERT OR IGNORE INTO blobs(hash,size,created_at) VALUES(?,?,?)')
      .run(hash, size, Date.now())
  }
  blobSize(hash: string): number | undefined {
    const row = this.db.prepare('SELECT size FROM blobs WHERE hash=?').get(hash)
    return row ? Number(row.size) : undefined
  }
  hasBlob(hash: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM blobs WHERE hash=?').get(hash)
  }
  private static readonly blobOwners = [
    'SELECT 1 FROM attachments WHERE blob_hash=b.hash',
    'SELECT 1 FROM canvas_backgrounds WHERE blob_hash=b.hash',
    ASSET_BLOB_OWNER,
  ]
  /** Stored content no owner references; staged downloads are the store's own references. */
  unreferencedBlobs(): string[] {
    return this.db
      .prepare(
        `SELECT hash FROM blobs b WHERE ${Store.blobOwners.map((owner) => `NOT EXISTS (${owner})`).join(' AND ')}`,
      )
      .all()
      .map((row) => String(row.hash))
  }
  removeBlobIfUnreferenced(hash: string): boolean {
    return (
      this.db
        .prepare(
          `DELETE FROM blobs AS b WHERE hash=? AND ${Store.blobOwners.map((owner) => `NOT EXISTS (${owner})`).join(' AND ')}`,
        )
        .run(hash).changes > 0
    )
  }
  addSession(id: string) {
    this.db.prepare('DELETE FROM sessions WHERE expires < ?').run(Date.now())
    this.db.prepare('INSERT INTO sessions VALUES(?,?)').run(id, Date.now() + 7 * 86400000)
  }
  issuePairingCode(connectionId: string) {
    const code = randomBytes(32).toString('base64url')
    using transaction = this.begin()
    this.revokeConnectionCredentials(connectionId)
    this.db
      .prepare('INSERT INTO pairing_codes VALUES(?,?,?)')
      .run(connectionId, credentialHash(code), Date.now() + 10 * 60_000)
    transaction.commit()
    return code
  }
  redeemPairingCode(code: string, existingId?: string) {
    // Roll back the claim if this machine needs --replace, so the same URL still works.
    using transaction = this.begin()
    const row = this.db
      .prepare('DELETE FROM pairing_codes WHERE code_hash=? AND expires>? RETURNING connection_id')
      .get(credentialHash(code), Date.now())
    if (!row) return
    const connection = this.get<Connection>('connection', String(row.connection_id))
    if (connection?.transport !== 'connect') return
    if (existingId && existingId !== connection.id) return 'conflict'
    const token = this.issueConnectionToken(connection.id)
    transaction.commit()
    return { connectionId: connection.id, name: connection.name, token }
  }
  issueConnectionToken(connectionId: string): string {
    const token = randomBytes(32).toString('base64url')
    this.db
      .prepare('INSERT OR REPLACE INTO connection_tokens VALUES(?,?)')
      .run(connectionId, credentialHash(token))
    return token
  }
  connectionForToken(token: string): Connection | undefined {
    const row = this.db
      .prepare('SELECT connection_id FROM connection_tokens WHERE token_hash=?')
      .get(credentialHash(token))
    return row ? this.get<Connection>('connection', String(row.connection_id)) : undefined
  }
  private revokeConnectionCredentials(connectionId: string) {
    this.db.prepare('DELETE FROM connection_tokens WHERE connection_id=?').run(connectionId)
    this.db.prepare('DELETE FROM pairing_codes WHERE connection_id=?').run(connectionId)
  }
  hasSession(id: string) {
    return !!this.db.prepare('SELECT id FROM sessions WHERE id=? AND expires>?').get(id, Date.now())
  }
  removeSession(id: string) {
    this.db.prepare('DELETE FROM sessions WHERE id=?').run(id)
    this.cancelRemovals((item) => item.sessionId === id)
    this.emit('sessions')
  }
  removeOtherSessions(id: string) {
    this.db.prepare('DELETE FROM sessions WHERE id != ?').run(id)
    this.cancelRemovals((item) => item.sessionId !== id)
    this.emit('sessions')
  }
  close() {
    this.cancelRemovals(() => true)
    this.emit('close')
    this.presence.close()
    this.removeAllListeners()
    this.db.close()
  }
}
