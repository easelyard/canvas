import { blobUrl } from '../../../../shared/blob-url.ts'
import { isAttachmentId } from '../../../../shared/attachment.ts'
import { isBrowserInstance } from '../instances/instance-id.ts'
import { resolveApiUrl } from '../instances/instance-url.ts'
import { t } from '../../plugins/i18n.ts'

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

/** An explicit transfer reads only the saved source account, never the active target's URL. */
export async function readReferencedFile(
  reference: CanvasFileReference,
  access: (instance: string) => FileSourceAccess | undefined,
  signal: AbortSignal,
  request: typeof fetch = fetch,
): Promise<File> {
  const source = access(reference.instance)
  if (!source) throw new Error(t('fileTransfer.sourceMissing'))
  if (source.base !== reference.base) throw new Error(t('fileTransfer.sourceChanged'))
  if (!source.token) throw new Error(t('fileTransfer.loginRequired'))
  const assertCurrent = () => {
    signal.throwIfAborted()
    const current = access(reference.instance)
    if (!current || current.base !== source.base || current.token !== source.token)
      throw new Error(t('fileTransfer.sourceChanged'))
  }
  assertCurrent()
  const url = resolveApiUrl(source.base, blobUrl(reference))
  const interrupted = () => {
    signal.throwIfAborted()
    throw new Error(t('fileTransfer.failed'))
  }
  const response = await request(url, {
    headers: { Authorization: `Bearer ${source.token}` },
    credentials: 'omit',
    redirect: 'error',
    signal,
  }).catch(interrupted)
  assertCurrent()
  if (response.status === 401 || response.status === 403)
    throw new Error(t('fileTransfer.loginRequired'))
  if (response.status === 404) throw new Error(t('fileTransfer.fileMissing'))
  if (!response.ok) throw new Error(t('fileTransfer.failed'))
  const blob = await response.blob().catch(interrupted)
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
