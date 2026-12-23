import { createHash, randomUUID, type Hash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, readdir, rename, rm, type FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { getMimeType } from 'hono/utils/mime'
import type { Attachment, AttachmentContext, FileOrigin, StagedFrom } from './model.ts'
import type { Store } from './state.ts'

export function safeFilename(value: string): string {
  if (
    !value ||
    Buffer.byteLength(value, 'utf8') > 255 ||
    Buffer.from(value).toString() !== value ||
    /[/\\\x00-\x1f\x7f]/u.test(value) ||
    value === '.' ||
    value === '..'
  )
    throw new Error('Invalid filename')
  return value
}

async function writeAll(file: FileHandle, chunk: Buffer, position: number) {
  let offset = 0
  while (offset < chunk.length) {
    const result = await file.write(chunk, offset, chunk.length - offset, position + offset)
    if (!result.bytesWritten) throw new Error('Could not write file asset')
    offset += result.bytesWritten
  }
}

async function syncDirectory(path: string) {
  const directory = await open(path, constants.O_RDONLY | constants.O_DIRECTORY)
  try {
    await directory.sync()
  } finally {
    await directory.close()
  }
}

export const isBlobHash = (value: string) => /^[0-9a-f]{64}$/u.test(value)

/** A blob being written: its bytes go to a private partial file while they are hashed. */
export interface BlobWrite {
  write(chunk: Uint8Array): Promise<void>
  /** The finished content's hash and size; the partial file stays until `commit` or `abort`. */
  finish(): Promise<{ hash: string; size: number }>
  /**
   * Makes the content a stored blob and runs `reference` while no collection can remove it; the
   * reference records its owner in the same lock, so a blob is never collected between the two.
   */
  commit<T>(reference: (hash: string, size: number) => T | Promise<T>): Promise<T>
  abort(): Promise<void>
}

export interface AttachmentUpload {
  write(chunk: Uint8Array): Promise<void>
  complete(
    context: AttachmentContext,
    signal?: AbortSignal,
  ): Promise<Attachment & { temporary: boolean }>
  abort(): Promise<void>
}

/**
 * Every byte Canvas stores, addressed by its SHA-256: `blobs/<first two hex>/<hash>`. Owners
 * (attachments, asset versions, backgrounds, staged previews) reference a hash; one collector
 * removes a blob once nothing references it. A per-hash lock orders a new reference against the
 * removal of the same content, since a hash can be written again while it is being collected.
 */
export class AssetStore {
  private readonly blobs: string
  private readonly temporary: string
  private collectQueued = false
  private closed = false
  private initialized?: Promise<void>
  private locks = new Map<string, Promise<unknown>>()
  /** Uploads waiting for their Asset: in-memory references that expire if never used. */
  private holds = new Map<string, ReturnType<typeof setTimeout>>()
  /** Staged downloads: in-memory references to blobs, each with its own expiry. */
  private stagedFiles = new Map<
    string,
    {
      attachment: Attachment
      origin?: FileOrigin
      /** The terminal it came from and how, which an Asset made from it belongs to and records. */
      from: StagedFrom
      expiresAt: number
      timer: ReturnType<typeof setTimeout>
    }
  >()

  private readonly store
  private readonly options

  constructor(dataDirectory: string, store: Store, options: { temporaryTtlMs?: number } = {}) {
    this.store = store
    this.options = options
    this.blobs = join(dataDirectory, 'blobs')
    this.temporary = join(dataDirectory, 'tmp')
    store.on('change', this.scheduleCollect)
  }

  /** Runs `task` with this hash locked; tasks on one hash run one at a time, in order. */
  private async locked<T>(hash: string, task: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(hash) ?? Promise.resolve()
    const run = previous.then(task, task)
    const settled = run.catch(() => {})
    this.locks.set(hash, settled)
    try {
      return await run
    } finally {
      if (this.locks.get(hash) === settled) this.locks.delete(hash)
    }
  }

  blobPath(hash: string) {
    if (!isBlobHash(hash)) throw new Error('Invalid blob')
    return join(this.blobs, hash.slice(0, 2), hash)
  }

  /** Starts writing new content; nothing is visible until it is committed. */
  async beginBlob(): Promise<BlobWrite> {
    if (this.closed) throw new Error('File storage is closed')
    await this.initialize()
    const partial = join(this.temporary, `${randomUUID()}.part`)
    const file = await open(
      partial,
      constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0),
      0o600,
    )
    const digest: Hash = createHash('sha256')
    let written = 0,
      open_ = true,
      finished: { hash: string; size: number } | undefined
    const abort = async () => {
      if (!open_) return
      open_ = false
      await file.close().catch(() => {})
      await rm(partial, { force: true })
    }
    return {
      write: async (input) => {
        if (!open_ || finished) throw new Error('Upload is closed')
        const chunk = Buffer.from(input)
        await writeAll(file, chunk, written)
        digest.update(chunk)
        written += chunk.length
      },
      finish: async () => {
        if (!open_) throw new Error('Upload is closed')
        if (!finished) {
          await file.sync()
          await file.close()
          finished = { hash: digest.digest('hex'), size: written }
        }
        return finished
      },
      commit: async (reference) => {
        if (!open_) throw new Error('Upload is closed')
        if (!finished) throw new Error('Upload is not finished')
        const { hash, size } = finished
        try {
          return await this.locked(hash, async () => {
            if (this.closed) throw new Error('File storage is closed')
            const path = this.blobPath(hash)
            const existing = await lstat(path).catch(() => undefined)
            if (existing?.isFile() && existing.size === size) await rm(partial, { force: true })
            else {
              await mkdir(join(this.blobs, hash.slice(0, 2)), { recursive: true, mode: 0o700 })
              await rename(partial, path)
              await syncDirectory(join(this.blobs, hash.slice(0, 2)))
            }
            this.store.contents.recordBlob(hash, size)
            try {
              return await reference(hash, size)
            } catch (error) {
              // An owner that could not be recorded leaves no content behind.
              await this.releaseIfUnowned(hash)
              throw error
            }
          })
        } finally {
          open_ = false
          await rm(partial, { force: true })
        }
      },
      abort,
    }
  }

  /**
   * Stores uploaded content that an Asset will reference by hash. The upload keeps it for an hour,
   * long enough for a browser or the CLI to send the Asset that names it.
   */
  async receive(
    chunks: AsyncIterable<Uint8Array>,
    size: number,
    signal?: AbortSignal,
  ): Promise<{ hash: string; size: number }> {
    if (!Number.isSafeInteger(size) || size < 0) throw new Error('Invalid file size')
    const blob = await this.beginBlob()
    try {
      let written = 0
      for await (const chunk of chunks) {
        signal?.throwIfAborted()
        written += chunk.byteLength
        if (written > size) throw new Error('File transfer exceeded declared length')
        await blob.write(chunk)
      }
      if (written !== size) throw new Error('File transfer ended before declared length')
      await blob.finish()
      signal?.throwIfAborted()
      return await blob.commit((hash, size) => {
        clearTimeout(this.holds.get(hash))
        const timer = setTimeout(
          () => {
            this.holds.delete(hash)
            this.scheduleCollect()
          },
          this.options.temporaryTtlMs ?? 60 * 60_000,
        )
        timer.unref()
        this.holds.set(hash, timer)
        return { hash, size }
      })
    } catch (error) {
      await blob.abort()
      throw error
    }
  }

  /** Stores bytes already in memory, such as a wallpaper, and records their owner. */
  async storeBytes<T>(bytes: Uint8Array, reference: (hash: string) => T): Promise<T> {
    const blob = await this.beginBlob()
    try {
      await blob.write(bytes)
      await blob.finish()
      return await blob.commit((hash) => reference(hash))
    } catch (error) {
      await blob.abort()
      throw error
    }
  }

  /** An attachment upload: one blob with a filename, owned by a note, a composer or a download. */
  async begin(input: { filename: string; size: number }): Promise<AttachmentUpload> {
    const filename = safeFilename(input.filename)
    if (!Number.isSafeInteger(input.size) || input.size < 0) throw new Error('Invalid file size')
    const blob = await this.beginBlob()
    let written = 0
    return {
      write: async (chunk) => {
        if (written + chunk.byteLength > input.size)
          throw new Error('File transfer exceeded declared length')
        await blob.write(chunk)
        written += chunk.byteLength
      },
      complete: async (context, signal) => {
        if (written !== input.size) throw new Error('File transfer ended before declared length')
        try {
          signal?.throwIfAborted()
          await blob.finish()
          signal?.throwIfAborted()
          const temporary = 'staged' in context
          return await blob.commit((hash, size) => {
            signal?.throwIfAborted()
            if (this.closed) throw new Error('Upload is closed')
            const attachment: Attachment = {
              id: randomUUID(),
              filename,
              size,
              hash,
              mime: getMimeType(filename) || 'application/octet-stream',
              createdAt: Date.now(),
              ...(context.origin ? { originPreview: true } : {}),
            }
            if (temporary) this.stage(attachment, context.origin, context.staged)
            else if (!this.store.contents.commitAttachment(attachment, context))
              throw new Error('File destination no longer exists')
            return { ...attachment, temporary }
          })
        } catch (error) {
          await blob.abort()
          throw error
        }
      },
      abort: () => blob.abort(),
    }
  }

  private stage(attachment: Attachment, origin: FileOrigin | undefined, from: StagedFrom) {
    const ttl = this.options.temporaryTtlMs ?? 60 * 60_000
    const timer = setTimeout(() => this.discardTemporary(attachment.id), ttl)
    timer.unref()
    this.stagedFiles.set(attachment.id, {
      attachment,
      origin,
      from,
      expiresAt: Date.now() + ttl,
      timer,
    })
  }

  /** A blob's bytes, whole or one inclusive byte range; undefined once it is gone. */
  async readBlob(
    hash: string,
    size: number,
    range?: { start: number; end: number },
  ): Promise<Readable | undefined> {
    if (
      range &&
      (!Number.isSafeInteger(range.start) ||
        !Number.isSafeInteger(range.end) ||
        range.start < 0 ||
        range.end < range.start ||
        range.end >= size)
    )
      return undefined
    let handle: FileHandle | undefined
    try {
      handle = await open(this.blobPath(hash), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
      const info = await handle.stat()
      if (!info.isFile() || info.size !== size) {
        await handle.close()
        return undefined
      }
      return handle.createReadStream(range)
    } catch {
      await handle?.close().catch(() => {})
      return undefined
    }
  }

  async read(
    id: string,
    range?: { start: number; end: number },
  ): Promise<{ body: Readable; attachment: Attachment } | undefined> {
    if (this.closed) return undefined
    await this.initialize()
    const attachment = this.store.contents.attachment(id)
    const body = attachment && (await this.readBlob(attachment.hash, attachment.size, range))
    return body ? { body, attachment } : undefined
  }

  async readTemporary(
    id: string,
    range?: { start: number; end: number },
  ): Promise<{ body: Readable; attachment: Attachment } | undefined> {
    if (this.closed) return undefined
    await this.initialize()
    const staged = this.stagedFiles.get(id)
    if (!staged) return undefined
    if (staged.expiresAt <= Date.now()) {
      this.discardTemporary(id)
      return undefined
    }
    const body = await this.readBlob(staged.attachment.hash, staged.attachment.size, range)
    return body ? { body, attachment: staged.attachment } : undefined
  }

  /** A staged download's file, for turning a temporary preview into a stored one. */
  temporaryAttachment(id: string) {
    const staged = this.stagedFiles.get(id)
    return staged && staged.expiresAt > Date.now()
      ? { attachment: staged.attachment, origin: staged.origin, from: staged.from }
      : undefined
  }

  discardTemporary(id: string): void {
    const staged = this.stagedFiles.get(id)
    if (!staged) return
    clearTimeout(staged.timer)
    this.stagedFiles.delete(id)
    this.scheduleCollect()
  }

  private scheduleCollect = () => {
    if (this.collectQueued || this.closed) return
    this.collectQueued = true
    queueMicrotask(() => {
      this.collectQueued = false
      if (!this.closed) void this.collect().catch(() => {})
    })
  }

  /** Removes attachments nothing owns, then blobs nothing references, each under its lock. */
  async collect() {
    for (const id of this.store.contents.attachmentIds()) {
      if (this.closed) return
      this.store.contents.removeAttachmentIfUnreferenced(id)
    }
    for (const hash of this.store.contents.unreferencedBlobs()) {
      if (this.closed) return
      // A reference written since the query keeps the blob.
      await this.locked(hash, () => this.releaseIfUnowned(hash))
    }
  }

  /** Removes content no record and no staged download owns; callers hold its lock. */
  private async releaseIfUnowned(hash: string) {
    if (this.holds.has(hash)) return
    if (this.stagedFiles.values().some((staged) => staged.attachment.hash === hash)) return
    if (this.store.contents.removeBlobIfUnreferenced(hash))
      await rm(this.blobPath(hash), { force: true })
  }

  private initialize(): Promise<void> {
    this.initialized ??= (async () => {
      await privateDirectory(this.temporary)
      await privateDirectory(this.blobs)
      // Only names created by this store are eligible for crash recovery.
      const generated = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\.part$/iu
      for (const entry of await readdir(this.temporary))
        if (generated.test(entry)) await rm(join(this.temporary, entry), { force: true })
      // A blob file without its row is a write that crashed before its owner was recorded.
      for (const prefix of await readdir(this.blobs))
        if (/^[0-9a-f]{2}$/u.test(prefix))
          for (const hash of await readdir(join(this.blobs, prefix)))
            if (isBlobHash(hash) && hash.startsWith(prefix) && !this.store.contents.hasBlob(hash))
              await this.locked(hash, () => rm(join(this.blobs, prefix, hash), { force: true }))
      await this.collect()
    })()
    return this.initialized
  }

  async close(): Promise<void> {
    this.closed = true
    this.store.off('change', this.scheduleCollect)
    await this.initialized?.catch(() => {})
    for (const staged of this.stagedFiles.values()) clearTimeout(staged.timer)
    this.stagedFiles.clear()
    for (const timer of this.holds.values()) clearTimeout(timer)
    this.holds.clear()
    await Promise.all(this.locks.values())
  }
}

async function privateDirectory(path: string) {
  await mkdir(path, { recursive: true, mode: 0o700 })
  const info = await lstat(path)
  if (
    !info.isDirectory() ||
    info.isSymbolicLink() ||
    info.uid !== process.getuid?.() ||
    info.mode & 0o077
  )
    throw new Error('File storage directory is not private')
}
