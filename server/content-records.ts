// Stored content and what owns it: attachments of notes and composers, canvas backgrounds, and the
// composers themselves. Asset versions own content too, and are kept in asset-records.ts.
import { randomUUID } from 'node:crypto'
import { getMimeType } from 'hono/utils/mime'
import type { TerminalRef } from '../shared/ids.ts'
import { safeFilename } from './assets.ts'
import { ASSET_BLOB_OWNER } from './asset-records.ts'
import type {
  Attachment,
  AttachmentContext,
  CanvasBackground,
  Composer,
  ComposerView,
  StoredFile,
} from './model.ts'
import type { Store } from './state.ts'

export const CONTENT_SCHEMA = [
  // Every stored byte is a content-addressed blob; owners reference its hash.
  'CREATE TABLE IF NOT EXISTS blobs (hash TEXT PRIMARY KEY, size INTEGER NOT NULL CHECK(size >= 0), created_at INTEGER NOT NULL)',
  "CREATE TABLE IF NOT EXISTS canvas_backgrounds (canvas_id TEXT PRIMARY KEY, image_id TEXT NOT NULL UNIQUE, opacity REAL NOT NULL CHECK(opacity >= 0 AND opacity <= 1), blob_hash TEXT NOT NULL REFERENCES blobs(hash), document_kind TEXT NOT NULL DEFAULT 'canvas' CHECK(document_kind = 'canvas'), FOREIGN KEY(document_kind, canvas_id) REFERENCES documents(kind, id) ON DELETE CASCADE)",
  'CREATE TABLE IF NOT EXISTS attachments (id TEXT PRIMARY KEY, filename TEXT NOT NULL, blob_hash TEXT NOT NULL REFERENCES blobs(hash), created_at INTEGER NOT NULL)',
  'CREATE INDEX IF NOT EXISTS attachments_blob ON attachments(blob_hash)',
  // `note_id` names the attachment's owner, a note or a composer.
  'CREATE TABLE IF NOT EXISTS note_attachments (note_id TEXT NOT NULL, attachment_id TEXT NOT NULL REFERENCES attachments(id) ON DELETE CASCADE, PRIMARY KEY(note_id,attachment_id))',
  'CREATE INDEX IF NOT EXISTS note_attachments_attachment ON note_attachments(attachment_id)',
]

/** A blob no owner references; staged downloads are the asset store's own references. */
const UNREFERENCED = [
  'SELECT 1 FROM attachments WHERE blob_hash=b.hash',
  'SELECT 1 FROM canvas_backgrounds WHERE blob_hash=b.hash',
  ASSET_BLOB_OWNER,
]
  .map((owner) => `NOT EXISTS (${owner})`)
  .join(' AND ')

const attachmentOf = (row: Record<string, unknown>): Attachment => ({
  id: String(row.id),
  filename: String(row.filename),
  size: Number(row.size),
  hash: String(row.blob_hash),
  mime: getMimeType(String(row.filename)) || 'application/octet-stream',
  createdAt: Number(row.created_at),
})

export class ContentRecords {
  private readonly store

  constructor(store: Store) {
    this.store = store
  }

  private get db() {
    return this.store.db
  }

  // Blobs.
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
    return this.blobSize(hash) !== undefined
  }

  unreferencedBlobs(): string[] {
    return this.db
      .prepare(`SELECT hash FROM blobs b WHERE ${UNREFERENCED}`)
      .all()
      .map((row) => String(row.hash))
  }

  removeBlobIfUnreferenced(hash: string): boolean {
    return (
      this.db.prepare(`DELETE FROM blobs AS b WHERE hash=? AND ${UNREFERENCED}`).run(hash).changes >
      0
    )
  }

  // Attachments.
  /** What a note or a composer holds, by the owner's id. */
  attachments(owner: string): Attachment[] {
    return this.db
      .prepare(
        'SELECT f.*, b.size FROM attachments f JOIN blobs b ON b.hash=f.blob_hash JOIN note_attachments n ON n.attachment_id=f.id WHERE n.note_id=? ORDER BY f.rowid',
      )
      .all(owner)
      .map(attachmentOf)
  }

  attachment(id: string): Attachment | undefined {
    const row = this.db
      .prepare(
        'SELECT f.*, b.size FROM attachments f JOIN blobs b ON b.hash=f.blob_hash WHERE f.id=?',
      )
      .get(id)
    return row && attachmentOf(row)
  }

  private attach(
    owner: string,
    { id, filename, hash, createdAt }: Omit<Attachment, 'size' | 'mime'>,
  ) {
    this.db
      .prepare('INSERT INTO attachments(id,filename,blob_hash,created_at) VALUES(?,?,?,?)')
      .run(id, filename, hash, createdAt)
    this.db
      .prepare('INSERT INTO note_attachments(note_id,attachment_id) VALUES(?,?)')
      .run(owner, id)
  }

  /** Records an attachment with its owning note or composer; false once that owner is gone. */
  commitAttachment(attachment: Attachment, context: AttachmentContext): boolean {
    if ('staged' in context) return false
    using transaction = this.store.begin()
    let owner: string
    if ('composer' in context) {
      if (!this.store.directory.find(context.composer.terminalId)) return false
      owner = this.ensureComposer(context.composer).id
    } else {
      owner = context.noteId
      if (this.store.automation.noteHeld(owner) || !this.store.canvases.hasNote(owner)) return false
    }
    this.attach(owner, attachment)
    transaction.commit()
    this.store.publish()
    return true
  }

  /** New attachments of stored content, without copying bytes; undefined if some content is gone. */
  private referenceFiles(owner: string, files: readonly StoredFile[]): Attachment[] | undefined {
    if (files.some((file) => !this.hasBlob(file.hash))) return
    return files.map(({ hash, filename }) => {
      const id = randomUUID()
      this.attach(owner, { id, filename: safeFilename(filename), hash, createdAt: Date.now() })
      return this.attachment(id)!
    })
  }

  referenceNoteFiles(noteId: string, files: readonly StoredFile[]): Attachment[] | undefined {
    using transaction = this.store.begin()
    if (!this.store.canvases.hasNote(noteId)) return
    const attachments = this.referenceFiles(noteId, files)
    if (!attachments) return
    transaction.commit()
    this.store.publish()
    return attachments
  }

  referenceComposerFiles(
    target: TerminalRef,
    files: readonly StoredFile[],
  ): Attachment[] | undefined {
    using transaction = this.store.begin()
    if (!this.store.directory.find(target.terminalId)) return
    const attachments = this.referenceFiles(this.ensureComposer(target).id, files)
    if (!attachments) return
    transaction.commit()
    this.store.publish()
    return attachments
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

  /** Lets go of everything an owner holds, inside the caller's transaction. */
  releaseAttachments(owner: string) {
    this.db.prepare('DELETE FROM note_attachments WHERE note_id=?').run(owner)
  }

  // Composers.
  composer({ terminalId }: TerminalRef): Composer | undefined {
    return this.store.get<Composer>('composer', terminalId)
  }

  /** The stored draft, or the empty one of a window that has none. */
  currentComposer(target: TerminalRef): ComposerView {
    return this.composerView(
      this.composer(target) ?? { id: '', ...target, content: '', version: 0 },
    )
  }

  /** Every stored draft, by its window. */
  composers(): Record<string, ComposerView> {
    return Object.fromEntries(
      this.store
        .list<Composer>('composer')
        .map((composer) => [composer.terminalId, this.composerView(composer)]),
    )
  }

  private composerView(composer: Composer): ComposerView {
    return { ...composer, attachments: this.attachments(composer.id) }
  }

  /** The draft files are attached to, made inside the caller's transaction when there is none. */
  private ensureComposer({ terminalId }: TerminalRef): Composer {
    const existing = this.composer({ terminalId })
    if (existing) return existing
    const composer = { id: randomUUID(), terminalId, content: '', version: 0 }
    this.store.upsert('composer', terminalId, composer)
    return composer
  }

  /** Writes a draft; an empty one that holds no files is removed. */
  updateComposer(target: TerminalRef, content: string): ComposerView {
    const { terminalId } = target
    using transaction = this.store.begin()
    if (!this.store.directory.find(terminalId)) throw new Error('Window not found')
    const current = this.currentComposer(target)
    if (current.content === content) return current
    const { attachments, ...composer } = {
      ...current,
      id: current.id || randomUUID(),
      content,
      version: current.version + 1,
    }
    const kept = !!content || attachments.length > 0
    if (kept) this.store.upsert('composer', terminalId, composer)
    else this.store.erase('composer', terminalId)
    transaction.commit()
    this.store.publish()
    return { ...composer, id: kept ? composer.id : '', attachments }
  }

  /** Forgets the drafts of closed windows, inside the caller's transaction. */
  removeComposers(terminalIds: Iterable<string>) {
    for (const terminalId of terminalIds) {
      const composer = this.composer({ terminalId })
      if (!composer) continue
      this.releaseAttachments(composer.id)
      this.store.erase('composer', terminalId)
    }
  }

  // Backgrounds.
  canvasBackground(canvasId: string): CanvasBackground | null {
    const row = this.db
      .prepare('SELECT image_id, opacity FROM canvas_backgrounds WHERE canvas_id=?')
      .get(canvasId)
    return row
      ? { url: `/api/backgrounds/${String(row.image_id)}`, opacity: Number(row.opacity) }
      : null
  }

  setCanvasBackground(canvasId: string, hash: string, opacity: number) {
    this.db
      .prepare(
        'INSERT INTO canvas_backgrounds(canvas_id,image_id,opacity,blob_hash) VALUES(?,?,?,?) ON CONFLICT(canvas_id) DO UPDATE SET image_id=excluded.image_id, opacity=excluded.opacity, blob_hash=excluded.blob_hash',
      )
      .run(canvasId, randomUUID(), opacity, hash)
    this.store.publish()
  }

  setCanvasBackgroundOpacity(canvasId: string, opacity: number) {
    this.db
      .prepare('UPDATE canvas_backgrounds SET opacity=? WHERE canvas_id=?')
      .run(opacity, canvasId)
    this.store.publish()
  }

  removeCanvasBackground(canvasId: string) {
    this.db.prepare('DELETE FROM canvas_backgrounds WHERE canvas_id=?').run(canvasId)
    this.store.publish()
  }

  /** The content of a background image, by the id its address names. */
  backgroundImage(imageId: string): { hash: string; size: number } | undefined {
    const row = this.db
      .prepare(
        'SELECT b.hash, b.size FROM canvas_backgrounds c JOIN blobs b ON b.hash=c.blob_hash WHERE c.image_id=?',
      )
      .get(imageId)
    return row && { hash: String(row.hash), size: Number(row.size) }
  }
}
