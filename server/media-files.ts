// The files the API serves by path: stored content, staged files, backgrounds and whole Assets.
import { Readable } from 'node:stream'
import { getMimeType } from 'hono/utils/mime'
import { idSource } from '../shared/ids.ts'
import type { AssetStore } from './assets.ts'
import { storedBackgroundContentType } from './backgrounds.ts'
import type { DownloadService } from './downloads.ts'
import { contentDisposition, type DownloadResponse } from './media.ts'
import type { Attachment } from './model.ts'
import type { Store } from './state.ts'
import { assetArchive } from './zip.ts'

const blobPath = /^\/api\/blobs\/([0-9a-f]{64})\/([^/?#\x00-\x20]+)$/u
const stagedPath = /^\/api\/downloads\/([A-Za-z0-9_-]{1,150})$/u
const backgroundPath = /^\/api\/backgrounds\/([A-Za-z0-9_-]{1,150})$/u
const archivePath = new RegExp(`^/api/assets/(${idSource('asset')})/archive$`, 'u')

export class MediaFiles {
  private readonly store
  private readonly assets
  private readonly downloads

  constructor(services: {
    store: Store
    assets: Pick<AssetStore, 'readBlob'>
    downloads: Pick<DownloadService, 'staged'>
  }) {
    this.store = services.store
    this.assets = services.assets
    this.downloads = services.downloads
  }

  /** The file at a path, as the session may see it: to save, or else to show. */
  async read(
    path: string,
    session: string,
    download: boolean,
  ): Promise<DownloadResponse | undefined> {
    const [, hash, name] = blobPath.exec(path) ?? []
    if (hash) return this.blob(hash, name!, download)
    const [, ticket] = stagedPath.exec(path) ?? []
    const staged = ticket && this.downloads.staged(ticket, session)
    if (staged) return this.content(staged.attachment, 'private, no-store', download)
    const [, background] = backgroundPath.exec(path) ?? []
    if (background) return this.background(background)
    const [, id] = archivePath.exec(path) ?? []
    const asset = id && this.store.assets.get(id)
    return asset ? assetArchive(asset, this.assets) : undefined
  }

  /** Stored content is named by its hash, so it never changes; its URL gives it a file name. */
  private async blob(hash: string, name: string, download: boolean) {
    let filename: string
    try {
      filename = decodeURIComponent(name)
    } catch {
      return
    }
    const size = this.store.contents.blobSize(hash)
    if (size === undefined) return
    const mime = getMimeType(filename) || 'application/octet-stream'
    const file = { hash, filename, size, mime }
    return this.content(file, 'private, max-age=31536000, immutable', download)
  }

  private async content(
    { hash, filename, size, mime }: Pick<Attachment, 'hash' | 'filename' | 'size' | 'mime'>,
    cacheControl: string,
    download: boolean,
  ) {
    const body = await this.assets.readBlob(hash, size)
    if (!body) return
    const sandbox = mime === 'application/pdf' ? '' : 'sandbox; '
    return {
      body,
      headers: {
        'Content-Type': mime,
        'Content-Length': String(size),
        'Content-Disposition': contentDisposition(filename, download ? 'attachment' : 'inline'),
        'X-Content-Type-Options': 'nosniff',
        'Cross-Origin-Resource-Policy': 'same-origin',
        'Content-Security-Policy': `default-src 'none'; ${sandbox}frame-ancestors 'self'`,
        'Referrer-Policy': 'no-referrer',
        'Cache-Control': cacheControl,
      },
      readRange: (start: number, end: number) => this.assets.readBlob(hash, size, { start, end }),
    }
  }

  private async background(id: string) {
    const image = this.store.contents.backgroundImage(id)
    const body = image && (await this.assets.readBlob(image.hash, image.size))
    if (!body) return
    const bytes = Buffer.concat(await body.toArray())
    return {
      body: Readable.from(bytes),
      headers: {
        'Content-Type': storedBackgroundContentType(bytes),
        'Content-Length': String(bytes.byteLength),
        'Cross-Origin-Resource-Policy': 'same-origin',
      },
    }
  }
}
