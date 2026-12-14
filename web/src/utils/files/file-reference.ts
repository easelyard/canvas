import { blobUrl } from '../../../../shared/blob-url.ts'
import { isAttachmentId } from '../../../../shared/attachment.ts'
import { isBrowserInstance } from '../instances/instance-id.ts'
import { resolveApiUrl } from '../instances/instance-url.ts'

export interface CanvasFileReference {
  instance: string
  base: string
  /** The note attachment it was copied from, which that same note can reuse as it is. */
  attachmentId?: string
  /** The content, which any instance's browser reads by hash. */
  hash: string
  filename: string
}
export interface FileSourceAccess {
  base: string
  token: string
}
export const CANVAS_FILE_TYPE = 'application/x-canvas-file'

export function parseFileReference(value: string): CanvasFileReference | undefined {
  if (value.length > 4096) return
  try {
    const data = JSON.parse(value)
    if (
      typeof data?.instance === 'string' &&
      isBrowserInstance(data.instance) &&
      typeof data.base === 'string' &&
      data.base.length <= 2048 &&
      (data.attachmentId === undefined ||
        (typeof data.attachmentId === 'string' && isAttachmentId(data.attachmentId))) &&
      typeof data.hash === 'string' &&
      /^[0-9a-f]{64}$/u.test(data.hash) &&
      typeof data.filename === 'string' &&
      data.filename.length > 0 &&
      data.filename.length <= 255
    )
      return {
        instance: data.instance,
        base: data.base,
        ...(data.attachmentId ? { attachmentId: data.attachmentId } : {}),
        hash: data.hash,
        filename: data.filename,
      }
  } catch {
    /* Not a Canvas file reference. */
  }
}
export function isFileReference(data: DataTransfer | null): data is DataTransfer {
  return !!data && data.types.includes(CANVAS_FILE_TYPE) && !data.types.includes('Files')
}
export function writeFileReference(
  data: DataTransfer | null,
  reference: CanvasFileReference,
): boolean {
  if (!data) return false
  data.effectAllowed = 'copy'
  data.setData(CANVAS_FILE_TYPE, JSON.stringify(reference))
  return true
}
export function readFileReference(data: DataTransfer | null) {
  return isFileReference(data) ? parseFileReference(data.getData(CANVAS_FILE_TYPE)) : undefined
}

/** An explicit transfer reads only the saved source account, never the active target's URL. */
export async function readReferencedFile(
  reference: CanvasFileReference,
  access: (instance: string) => FileSourceAccess | undefined,
  signal: AbortSignal,
  request: typeof fetch = fetch,
): Promise<File> {
  const source = access(reference.instance)
  if (!source) throw new Error('fileTransfer.sourceMissing')
  if (source.base !== reference.base) throw new Error('fileTransfer.sourceChanged')
  if (!source.token) throw new Error('fileTransfer.loginRequired')
  const assertCurrent = () => {
    signal.throwIfAborted()
    const current = access(reference.instance)
    if (!current || current.base !== source.base || current.token !== source.token)
      throw new Error('fileTransfer.sourceChanged')
  }
  assertCurrent()
  const url = resolveApiUrl(source.base, blobUrl(reference))
  const response = await request(url, {
    headers: { Authorization: `Bearer ${source.token}` },
    credentials: 'omit',
    redirect: 'error',
    signal,
  })
  assertCurrent()
  if (response.status === 401 || response.status === 403)
    throw new Error('fileTransfer.loginRequired')
  if (response.status === 404) throw new Error('fileTransfer.fileMissing')
  if (!response.ok) throw new Error('fileTransfer.failed')
  const blob = await response.blob()
  assertCurrent()
  const encoded = /filename\*=UTF-8''([^;]+)/iu.exec(
    response.headers.get('Content-Disposition') || '',
  )?.[1]
  let filename = 'file'
  try {
    if (encoded) filename = decodeURIComponent(encoded)
  } catch {
    /* Keep a safe generic filename when a proxy removes valid metadata. */
  }
  return new File([blob], filename, { type: blob.type })
}
