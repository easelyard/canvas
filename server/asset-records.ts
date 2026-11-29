// Assets: 1–N files with relative paths, each with retained versions, associated with a terminal.
import { randomUUID } from 'node:crypto'
import { posix } from 'node:path'
import { getMimeType } from 'hono/utils/mime'
import {
  assetName,
  type AssetAssociation,
  type AssetFileView,
  type AssetOrder,
  type AssetPage,
  type AssetSummary,
  type AssetVersionView,
  type AssetView,
} from '../shared/assets.ts'
import { isSystemCanvas, MAX_CANVAS_ITEMS } from '../shared/system-canvases.ts'
import type { Canvas, FileOrigin, Store } from './state.ts'

export const ASSET_SCHEMA = [
  "CREATE TABLE IF NOT EXISTS assets (id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, pushed_at INTEGER, origin TEXT NOT NULL CHECK(origin IN ('upload','terminal')), description TEXT NOT NULL DEFAULT '', source_id TEXT, window_id TEXT, deleted_at INTEGER, CHECK(window_id IS NULL OR source_id IS NOT NULL))",
  'CREATE INDEX IF NOT EXISTS assets_window ON assets(source_id, window_id)',
  'CREATE TABLE IF NOT EXISTS asset_entries (asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE, path TEXT NOT NULL, position INTEGER NOT NULL, PRIMARY KEY(asset_id,path))',
  // A version read from a connection keeps where: that connection, its address and the path.
  'CREATE TABLE IF NOT EXISTS asset_versions (asset_id TEXT NOT NULL, path TEXT NOT NULL, version INTEGER NOT NULL CHECK(version > 0), blob_hash TEXT NOT NULL REFERENCES blobs(hash), created_at INTEGER NOT NULL, origin_source_id TEXT, origin_source_key TEXT, origin_path TEXT, CHECK((origin_path IS NULL) = (origin_source_id IS NULL) AND (origin_path IS NULL) = (origin_source_key IS NULL)), PRIMARY KEY(asset_id,path,version), FOREIGN KEY(asset_id,path) REFERENCES asset_entries(asset_id,path) ON DELETE CASCADE)',
  'CREATE INDEX IF NOT EXISTS asset_versions_blob ON asset_versions(blob_hash)',
  // The last number each path was given, kept when the path is removed: numbers are never reused.
  'CREATE TABLE IF NOT EXISTS asset_version_numbers (asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE, path TEXT NOT NULL, last INTEGER NOT NULL CHECK(last > 0), PRIMARY KEY(asset_id,path))',
  'CREATE TABLE IF NOT EXISTS asset_seen (source_id TEXT NOT NULL, window_id TEXT NOT NULL, seen_at INTEGER NOT NULL, PRIMARY KEY(source_id,window_id))',
  // Timelines page through live Assets newest first, by creation or by last change.
  'CREATE INDEX IF NOT EXISTS assets_created ON assets(created_at) WHERE deleted_at IS NULL',
  'CREATE INDEX IF NOT EXISTS assets_updated ON assets(updated_at) WHERE deleted_at IS NULL',
  // Every browser hears of the latest pushes.
  'CREATE INDEX IF NOT EXISTS assets_pushed ON assets(pushed_at) WHERE deleted_at IS NULL AND pushed_at IS NOT NULL',
]
export const ASSET_BLOB_OWNER = 'SELECT 1 FROM asset_versions WHERE blob_hash=b.hash'

export const MAX_ASSET_FILES = 4096
/** How many of the latest terminal pushes every browser hears about. */
const RECENT_PUSHES = 20
const MAX_PATH = 4096

export class AssetConflict extends Error {
  constructor(readonly paths: string[]) {
    super(`Already in this Asset: ${paths.join(', ')}`)
  }
}

/** A relative POSIX path inside an Asset: no empty, `.` or `..` parts, no controls. */
export function assetPath(value: string): string {
  if (
    typeof value !== 'string' ||
    !value ||
    Buffer.byteLength(value) > MAX_PATH ||
    value.startsWith('/') ||
    /[\\\x00-\x1f\x7f]/u.test(value) ||
    value
      .split('/')
      .some((part) => !part || part === '.' || part === '..' || Buffer.byteLength(part) > 255)
  )
    throw new Error(`Invalid Asset path: ${JSON.stringify(value).slice(0, 200)}`)
  return value
}

/** The paths of `paths` that name `selector` itself or lie beneath it as a directory. */
export const selected = (paths: Iterable<string>, selector: string) =>
  [...paths].filter(
    (path) => path === selector || path.startsWith(selector.replace(/\/*$/u, '') + '/'),
  )

export interface NewFile {
  path: string
  hash: string
  /** Where on a connection this content was read, so HTML can be previewed from its directory. */
  origin?: FileOrigin
}

const UNDO_MS = 10_000

/**
 * The records of every Asset. Bytes are blobs; an Asset holds paths, each with versions, and the
 * terminal it belongs to. Callers hold no transaction; each change is one transaction.
 */
export class AssetRecords {
  /** Deleted Assets within their undo window, by undo token. */
  private deleted = new Map<
    string,
    {
      id: string
      timer: ReturnType<typeof setTimeout>
      cards: Array<{ canvasId: string; index: number; node: Canvas['nodes'][number] }>
    }
  >()

  constructor(private readonly store: Store) {
    // An undo window does not outlive the process that offered it.
    this.store.db.exec('DELETE FROM assets WHERE deleted_at IS NOT NULL')
    // The Assets page is read from when Canvas first keeps this record: earlier Assets are read.
    this.store.db
      .prepare("INSERT OR IGNORE INTO asset_seen(source_id,window_id,seen_at) VALUES('','',?)")
      .run(Date.now())
  }

  private get db() {
    return this.store.db
  }

  /** Changes with every change to an Asset, so timelines know to fetch their page again. */
  revision = 0
  // Every state the browsers receive holds the summary, so it is kept until an Asset or a read
  // mark changes, rather than counted again for every change to anything else.
  private kept?: AssetSummary
  private moved() {
    this.revision++
    this.kept = undefined
  }
  private changed() {
    this.moved()
    this.store.publish()
  }

  /** Each live Asset, newest first, with its files and their retained versions. */
  views(): AssetView[] {
    return this.load()
  }

  get(id: string): AssetView | undefined {
    return this.load([id])[0]
  }

  /** These live Assets, in the order asked; missing ones are left out. */
  many(ids: readonly string[]): AssetView[] {
    return ids.length ? this.load(ids) : []
  }

  /**
   * One page of a timeline, newest first: every live Asset, or one connection's, or one terminal's.
   * With `focus`, the page that holds that Asset.
   */
  page(query: {
    order: AssetOrder
    size: number
    page?: number
    focus?: string
    sourceId?: string
    windowId?: string
  }): AssetPage {
    const column = query.order === 'updated' ? 'updated_at' : 'created_at'
    const filters = [
      ['source_id', query.sourceId],
      ['window_id', query.windowId],
    ].filter((filter): filter is [string, string] => !!filter[1])
    const clause = ['deleted_at IS NULL', ...filters.map(([name]) => `${name}=?`)].join(' AND '),
      args = filters.map(([, value]) => value)
    const total = Number(
      this.db.prepare(`SELECT COUNT(*) AS n FROM assets WHERE ${clause}`).get(...args)!.n,
    )
    let page = Math.min(Math.max(1, query.page ?? 1), Math.max(1, Math.ceil(total / query.size)))
    const focused =
      query.focus &&
      this.db
        .prepare(`SELECT ${column} AS at, rowid AS row FROM assets WHERE id=? AND ${clause}`)
        .get(query.focus, ...args)
    if (focused) {
      const before = this.db
        .prepare(
          `SELECT COUNT(*) AS n FROM assets WHERE ${clause} AND (${column} > ? OR (${column} = ? AND rowid > ?))`,
        )
        .get(...args, Number(focused.at), Number(focused.at), Number(focused.row))!
      page = Math.floor(Number(before.n) / query.size) + 1
    }
    const ids = this.db
      .prepare(
        `SELECT id FROM assets WHERE ${clause} ORDER BY ${column} DESC, rowid DESC LIMIT ? OFFSET ?`,
      )
      .all(...args, query.size, (page - 1) * query.size)
      .map((row) => String(row.id))
    return { items: this.many(ids), total, page }
  }

  /** What every browser holds of the Assets: their count, unseen terminals and latest pushes. */
  summary(): AssetSummary {
    return (this.kept ??= this.count())
  }

  private count(): AssetSummary {
    // An Asset is read once seen on the Assets page or in its terminal's list after its last change.
    const page = Number(
      this.db.prepare("SELECT seen_at FROM asset_seen WHERE source_id='' AND window_id=''").get()
        ?.seen_at ?? 0,
    )
    let count = 0,
      unread = 0
    const unseen: string[] = []
    for (const row of this.db
      .prepare(
        'SELECT a.source_id, a.window_id, COUNT(*) AS total, SUM(a.updated_at > MAX(COALESCE(s.seen_at, 0), ?)) AS unread FROM assets a LEFT JOIN asset_seen s ON s.source_id=a.source_id AND s.window_id=a.window_id WHERE a.deleted_at IS NULL GROUP BY a.source_id, a.window_id',
      )
      .all(page)) {
      count += Number(row.total)
      unread += Number(row.unread)
      if (row.window_id !== null && Number(row.unread))
        unseen.push(`${String(row.source_id)}/${String(row.window_id)}`)
    }
    // A notice needs only each Asset's name: its description and file paths, not its versions.
    const pushed = this.db
      .prepare(
        `SELECT id, pushed_at, description, source_id, window_id FROM assets WHERE deleted_at IS NULL AND pushed_at IS NOT NULL ORDER BY pushed_at DESC, rowid DESC LIMIT ${RECENT_PUSHES}`,
      )
      .all()
    const paths = new Map<string, Array<{ path: string }>>()
    if (pushed.length)
      for (const row of this.db
        .prepare(
          `SELECT asset_id, path FROM asset_entries WHERE asset_id IN (${pushed.map(() => '?').join(',')})`,
        )
        .all(...pushed.map((row) => String(row.id)))) {
        const list = paths.get(String(row.asset_id)) ?? []
        paths.set(String(row.asset_id), list)
        list.push({ path: String(row.path) })
      }
    const pushes = pushed.map((row) => ({
      id: String(row.id),
      pushedAt: Number(row.pushed_at),
      name: assetName({
        description: String(row.description),
        files: paths.get(String(row.id)) ?? [],
      }),
      ...(row.source_id ? { sourceId: String(row.source_id) } : {}),
      ...(row.window_id ? { windowId: String(row.window_id) } : {}),
    }))
    return { revision: this.revision, count, unread, unseen, pushes }
  }

  private load(ids?: readonly string[]): AssetView[] {
    const only = ids === undefined ? '' : ` AND a.id IN (${ids.map(() => '?').join(',')})`,
      args = ids ?? []
    const rows = this.db
      .prepare(
        `SELECT * FROM assets a WHERE deleted_at IS NULL${only} ORDER BY created_at DESC, rowid DESC`,
      )
      .all(...args)
    const files = new Map<string, AssetFileView[]>()
    for (const row of this.db
      .prepare(
        `SELECT e.asset_id, e.path, e.position, v.version, v.blob_hash, v.created_at, v.origin_path, b.size FROM asset_entries e JOIN asset_versions v ON v.asset_id=e.asset_id AND v.path=e.path JOIN blobs b ON b.hash=v.blob_hash JOIN assets a ON a.id=e.asset_id WHERE a.deleted_at IS NULL${only} ORDER BY e.asset_id, e.position, e.path, v.version DESC`,
      )
      .all(...args)) {
      const asset = String(row.asset_id),
        path = String(row.path)
      const list = files.get(asset) ?? []
      files.set(asset, list)
      const version: AssetVersionView = {
        version: Number(row.version),
        hash: String(row.blob_hash),
        size: Number(row.size),
        createdAt: Number(row.created_at),
        ...(row.origin_path ? { sourcePreview: true as const } : {}),
      }
      const file = list.at(-1)?.path === path ? list.at(-1)! : undefined
      if (file) file.versions.push(version)
      else
        list.push({
          path,
          mime: getMimeType(posix.basename(path)) || 'application/octet-stream',
          current: version,
          versions: [version],
        })
    }
    const views = rows.map((row) => this.view(row, files.get(String(row.id)) ?? []))
    if (!ids) return views
    const byId = new Map(views.map((view) => [view.id, view]))
    return ids.flatMap((id) => byId.get(id) ?? [])
  }

  private view(row: Record<string, unknown>, files: AssetFileView[]): AssetView {
    return {
      id: String(row.id),
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
      ...(row.pushed_at ? { pushedAt: Number(row.pushed_at) } : {}),
      origin: row.origin as AssetView['origin'],
      description: String(row.description),
      ...(row.source_id ? { sourceId: String(row.source_id) } : {}),
      ...(row.window_id ? { windowId: String(row.window_id) } : {}),
      files,
    }
  }

  /**
   * A terminal's list, or with no terminal the Assets page, shows what is there now. Browsers hear
   * of it only when that read something: every open list marks again with each change.
   */
  markSeen(sourceId = '', windowId = '') {
    const before = this.summary()
    this.db
      .prepare(
        'INSERT INTO asset_seen(source_id,window_id,seen_at) VALUES(?,?,?) ON CONFLICT(source_id,window_id) DO UPDATE SET seen_at=excluded.seen_at',
      )
      .run(sourceId, windowId, Date.now())
    this.kept = undefined
    const after = this.summary()
    if (after.unread !== before.unread || after.unseen.join() !== before.unseen.join())
      this.store.publish()
  }

  private transaction<T>(task: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = task()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  private requireBlobs(files: NewFile[]) {
    for (const file of files)
      if (!this.store.hasBlob(file.hash)) throw new Error('File content is no longer available')
  }

  private checkFiles(files: NewFile[]) {
    if (!files.length) throw new Error('An Asset needs at least one file')
    const paths = files.map((file) => assetPath(file.path))
    const repeated = paths.filter((path, index) => paths.indexOf(path) !== index)
    if (repeated.length) throw new AssetConflict([...new Set(repeated)])
    // A path is a file or a directory, never both.
    const clash = paths.filter((path) => paths.some((other) => other.startsWith(path + '/')))
    if (clash.length) throw new AssetConflict(clash)
  }

  /** A new Asset holding these files, each as its first version. */
  create(input: {
    origin: AssetView['origin']
    description?: string
    association?: AssetAssociation
    /** A terminal sent it: browsers announce it. */
    pushed?: boolean
    /** A card for it on this canvas, made with it or not at all. */
    card?: { canvasId: string; x: number; y: number }
    files: NewFile[]
  }): AssetView {
    this.checkFiles(input.files)
    if (input.files.length > MAX_ASSET_FILES) throw new Error('Too many files for one Asset')
    const id = randomUUID(),
      now = Date.now()
    this.transaction(() => {
      this.requireBlobs(input.files)
      this.db
        .prepare(
          'INSERT INTO assets(id,created_at,updated_at,pushed_at,origin,description,source_id,window_id) VALUES(?,?,?,?,?,?,?,?)',
        )
        .run(
          id,
          now,
          now,
          input.pushed ? now : null,
          input.origin,
          (input.description ?? '').slice(0, 2000),
          input.association?.sourceId ?? null,
          input.association?.windowId ?? null,
        )
      input.files.forEach((file, position) => this.insertEntry(id, file, position, now))
      if (input.card) {
        const canvas = this.store.get<Canvas>('canvas', input.card.canvasId)
        if (!canvas) throw new Error('Canvas not found')
        this.store.placeAssetCard(canvas, id, input.card)
      }
    })
    this.changed()
    return this.get(id)!
  }

  private insertEntry(id: string, file: NewFile, position: number, now: number) {
    this.db
      .prepare('INSERT INTO asset_entries(asset_id,path,position) VALUES(?,?,?)')
      .run(id, file.path, position)
    this.appendVersion(id, file.path, file.hash, now, file.origin)
  }

  private live(id: string) {
    const row = this.db.prepare('SELECT * FROM assets WHERE id=? AND deleted_at IS NULL').get(id)
    if (!row) throw new Error('Asset not found')
    return row
  }

  private current(id: string, path: string) {
    const row = this.db
      .prepare(
        'SELECT version, blob_hash FROM asset_versions WHERE asset_id=? AND path=? ORDER BY version DESC LIMIT 1',
      )
      .get(id, path)
    return row ? { version: Number(row.version), hash: String(row.blob_hash) } : undefined
  }

  /**
   * Adds files to an Asset. A path that is already there is refused unless `replace`; replacing
   * with identical content changes nothing. Returns the paths that changed.
   */
  addFiles(
    id: string,
    files: NewFile[],
    options: { replace?: boolean; description?: string; pushed?: boolean } = {},
  ): { asset: AssetView; changed: string[]; unchanged: string[] } {
    this.checkFiles(files)
    const now = Date.now(),
      changed: string[] = [],
      unchanged: string[] = []
    this.transaction(() => {
      this.live(id)
      this.requireBlobs(files)
      const existing = this.db
        .prepare('SELECT path FROM asset_entries WHERE asset_id=?')
        .all(id)
        .map((row) => String(row.path))
      if (existing.length + files.length > MAX_ASSET_FILES)
        throw new Error('Too many files for one Asset')
      const present = new Set(existing)
      const taken = files.filter((file) => present.has(file.path)).map((file) => file.path)
      if (taken.length && !options.replace) throw new AssetConflict(taken)
      const clash = files
        .map((file) => file.path)
        .filter(
          (path) =>
            !present.has(path) &&
            existing.some((other) => other.startsWith(path + '/') || path.startsWith(other + '/')),
        )
      if (clash.length) throw new AssetConflict(clash)
      let position =
        Number(
          this.db.prepare('SELECT max(position) AS p FROM asset_entries WHERE asset_id=?').get(id)
            ?.p ?? -1,
        ) + 1
      for (const file of files) {
        const current = this.current(id, file.path)
        if (!current) {
          this.insertEntry(id, file, position++, now)
          changed.push(file.path)
        } else if (current.hash === file.hash) unchanged.push(file.path)
        else {
          this.appendVersion(id, file.path, file.hash, now, file.origin)
          changed.push(file.path)
        }
      }
      const describe = options.description !== undefined
      if (describe)
        this.db
          .prepare('UPDATE assets SET description=? WHERE id=?')
          .run(options.description!.slice(0, 2000), id)
      if (changed.length || describe)
        this.db.prepare('UPDATE assets SET updated_at=? WHERE id=?').run(now, id)
      if (changed.length && options.pushed)
        this.db.prepare('UPDATE assets SET pushed_at=? WHERE id=?').run(now, id)
      this.prune(this.store.settings().assetVersionLimit, id)
    })
    this.changed()
    return { asset: this.get(id)!, changed, unchanged }
  }

  /** The next version of a path: one past the last number it was ever given. */
  private appendVersion(id: string, path: string, hash: string, now: number, origin?: FileOrigin) {
    const last = this.db
      .prepare('SELECT last FROM asset_version_numbers WHERE asset_id=? AND path=?')
      .get(id, path)
    const next = Number(last?.last ?? 0) + 1
    this.db
      .prepare(
        'INSERT INTO asset_version_numbers(asset_id,path,last) VALUES(?,?,?) ON CONFLICT(asset_id,path) DO UPDATE SET last=excluded.last',
      )
      .run(id, path, next)
    this.db
      .prepare(
        'INSERT INTO asset_versions(asset_id,path,version,blob_hash,created_at,origin_source_id,origin_source_key,origin_path) VALUES(?,?,?,?,?,?,?,?)',
      )
      .run(
        id,
        path,
        next,
        hash,
        now,
        origin?.sourceId ?? null,
        origin?.sourceKey ?? null,
        origin?.path ?? null,
      )
  }

  /** Makes an older version current again, as a new version naming the same content. */
  restoreVersion(id: string, path: string, version: number): AssetView {
    const now = Date.now()
    let changed = false
    this.transaction(() => {
      this.live(id)
      const row = this.db
        .prepare(
          'SELECT blob_hash, origin_source_id, origin_source_key, origin_path FROM asset_versions WHERE asset_id=? AND path=? AND version=?',
        )
        .get(id, path, version)
      if (!row) throw new Error('Version not found')
      if (this.current(id, path)?.hash === String(row.blob_hash)) return
      this.appendVersion(id, path, String(row.blob_hash), now, versionOrigin(row))
      this.db.prepare('UPDATE assets SET updated_at=? WHERE id=?').run(now, id)
      this.prune(this.store.settings().assetVersionLimit, id)
      changed = true
    })
    if (changed) this.changed()
    return this.get(id)!
  }

  update(
    id: string,
    patch: { description?: string; association?: AssetAssociation | null },
  ): AssetView {
    this.transaction(() => {
      this.live(id)
      if (patch.description !== undefined)
        this.db
          .prepare('UPDATE assets SET description=? WHERE id=?')
          .run(patch.description.slice(0, 2000), id)
      if (patch.association !== undefined)
        this.db
          .prepare('UPDATE assets SET source_id=?, window_id=? WHERE id=?')
          .run(patch.association?.sourceId ?? null, patch.association?.windowId ?? null, id)
      this.db.prepare('UPDATE assets SET updated_at=? WHERE id=?').run(Date.now(), id)
    })
    this.changed()
    return this.get(id)!
  }

  /**
   * Removes the named paths (a directory names its whole subtree), or every path. An Asset left
   * empty is deleted, with its cards, and can be restored with the returned token for a while.
   */
  removeFiles(
    id: string,
    paths?: string[],
  ): {
    asset?: AssetView
    deleted: boolean
    removed: string[]
    undo?: { token: string; remainingMs: number }
  } {
    let removed: string[] = [],
      empty = false
    this.transaction(() => {
      this.live(id)
      const existing = this.db
        .prepare('SELECT path FROM asset_entries WHERE asset_id=?')
        .all(id)
        .map((row) => String(row.path))
      if (!paths) removed = existing
      else {
        const wanted = paths.map((path) => assetPath(path.replace(/\/+$/u, '')))
        const missing = wanted.filter((path) => !selected(existing, path).length)
        if (missing.length) throw new Error(`Not in this Asset: ${missing.join(', ')}`)
        removed = [...new Set(wanted.flatMap((path) => selected(existing, path)))]
      }
      empty = removed.length === existing.length
      if (!empty) {
        const remove = this.db.prepare('DELETE FROM asset_entries WHERE asset_id=? AND path=?')
        for (const path of removed) remove.run(id, path)
        this.db.prepare('UPDATE assets SET updated_at=? WHERE id=?').run(Date.now(), id)
      }
    })
    if (!empty) {
      this.changed()
      return { asset: this.get(id)!, deleted: false, removed }
    }
    return { deleted: true, removed, undo: this.delete(id) }
  }

  /** Deletes an Asset and every card showing it; undo restores both within the grace period. */
  delete(id: string): { token: string; remainingMs: number } {
    const cards: Array<{ canvasId: string; index: number; node: Canvas['nodes'][number] }> = []
    this.transaction(() => {
      this.live(id)
      this.db.prepare('UPDATE assets SET deleted_at=? WHERE id=?').run(Date.now(), id)
      const update = this.db.prepare("UPDATE documents SET body=? WHERE kind='canvas' AND id=?")
      for (const canvas of this.store.list<Canvas>('canvas')) {
        const nodes = canvas.nodes.filter((node, index) => {
          if (node.type !== 'asset' || node.assetId !== id) return true
          cards.push({ canvasId: canvas.id, index, node })
          return false
        })
        if (nodes.length !== canvas.nodes.length)
          update.run(JSON.stringify({ ...canvas, nodes }), canvas.id)
      }
    })
    const token = randomUUID()
    const timer = setTimeout(() => this.purge(id), UNDO_MS)
    timer.unref()
    this.deleted.set(token, { id, timer, cards })
    this.changed()
    return { token, remainingMs: UNDO_MS }
  }

  private purge(id: string) {
    for (const [token, item] of this.deleted)
      if (item.id === id) {
        clearTimeout(item.timer)
        this.deleted.delete(token)
      }
    this.db.prepare('DELETE FROM assets WHERE id=? AND deleted_at IS NOT NULL').run(id)
    this.changed()
  }

  undoDelete(token: string): AssetView | undefined {
    const item = this.deleted.get(token)
    if (!item) return
    const { id } = item
    clearTimeout(item.timer)
    this.deleted.delete(token)
    this.transaction(() => {
      this.db.prepare('UPDATE assets SET deleted_at=NULL WHERE id=?').run(id)
      const update = this.db.prepare("UPDATE documents SET body=? WHERE kind='canvas' AND id=?")
      for (const { canvasId, index, node } of item.cards) {
        const canvas = this.store.get<Canvas>('canvas', canvasId)
        // A canvas that went away, or filled up meanwhile, does not get its card back.
        if (
          !canvas ||
          isSystemCanvas(canvasId) ||
          canvas.nodes.length >= MAX_CANVAS_ITEMS ||
          canvas.nodes.some((item) => item.id === node.id)
        )
          continue
        canvas.nodes.splice(Math.min(index, canvas.nodes.length), 0, node)
        update.run(JSON.stringify(canvas), canvasId)
      }
    })
    this.changed()
    return this.get(id)
  }

  /** What lowering the cap to `limit` would remove: old versions and the bytes only they hold. */
  prunePreview(limit: number): { versions: number; bytes: number } {
    if (!limit) return { versions: 0, bytes: 0 }
    const row = this.db
      .prepare(
        `WITH ranked AS (SELECT v.asset_id, v.blob_hash, row_number() OVER (PARTITION BY v.asset_id, v.path ORDER BY v.version DESC) AS rank FROM asset_versions v), gone AS (SELECT blob_hash FROM ranked WHERE rank > ?) SELECT (SELECT count(*) FROM gone) AS versions, (SELECT coalesce(sum(b.size),0) FROM blobs b WHERE b.hash IN (SELECT blob_hash FROM gone) AND b.hash NOT IN (SELECT blob_hash FROM ranked WHERE rank <= ?) AND NOT EXISTS (SELECT 1 FROM attachments WHERE blob_hash=b.hash) AND NOT EXISTS (SELECT 1 FROM canvas_backgrounds WHERE blob_hash=b.hash)) AS bytes`,
      )
      .get(limit, limit)
    return { versions: Number(row?.versions ?? 0), bytes: Number(row?.bytes ?? 0) }
  }

  /** Keeps the newest `limit` versions of each path (of one Asset, or all); 0 keeps every one. */
  prune(limit: number, id?: string) {
    if (!limit) return 0
    const removed = this.db
      .prepare(
        `DELETE FROM asset_versions WHERE rowid IN (SELECT rowid FROM (SELECT rowid, row_number() OVER (PARTITION BY asset_id, path ORDER BY version DESC) AS rank FROM asset_versions ${id ? 'WHERE asset_id=?' : ''}) WHERE rank > ?)`,
      )
      .run(...(id ? [id, limit] : [limit])).changes
    // A cap lowered for every Asset changes what timelines show; the settings change publishes.
    if (!id && removed) this.moved()
    return removed
  }

  /** The content of one file: its current version, or a retained one. */
  file(id: string, path: string, version?: number) {
    const row = this.db
      .prepare(
        `SELECT v.version, v.blob_hash, b.size, v.origin_source_id, v.origin_source_key, v.origin_path FROM asset_versions v JOIN blobs b ON b.hash=v.blob_hash JOIN assets a ON a.id=v.asset_id WHERE a.deleted_at IS NULL AND v.asset_id=? AND v.path=? ${version ? 'AND v.version=?' : ''} ORDER BY v.version DESC LIMIT 1`,
      )
      .get(...(version ? [id, path, version] : [id, path]))
    return row
      ? {
          version: Number(row.version),
          hash: String(row.blob_hash),
          size: Number(row.size),
          origin: versionOrigin(row),
        }
      : undefined
  }
}

/** The connection a version was read from, if it was. */
const versionOrigin = (row: Record<string, unknown>): FileOrigin | undefined =>
  row.origin_path
    ? {
        sourceId: String(row.origin_source_id),
        sourceKey: String(row.origin_source_key),
        path: String(row.origin_path),
      }
    : undefined
