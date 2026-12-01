import type { TerminalConnection } from '../../utils/terminal/terminal-channels'
import { computed, shallowRef } from 'vue'
import { apiUrl } from '../../api/api'
import { notify } from '../notify'
import { downloadMedia } from './media'
import { filePreview, type FilePreview } from '../../utils/files/file-preview'
import type { AssetView } from '../../../../shared/assets'
import { assetLabel } from './assets'

export interface DownloadPreview {
  id: string
  filename: string
  size: number
  mime: string
  sourcePreview?: boolean
  /** An Asset's site shows in place of a file. */
  preview: Exclude<FilePreview, 'file'> | 'site'
  url: string
  /** The Asset the file is of, at `path`, so a page of its site can show the site. */
  asset?: AssetView
  path?: string
}

const previews = shallowRef<DownloadPreview[]>([])
export const downloadPreview = computed(() => previews.value[0])
export const downloadPreviewCount = computed(() => previews.value.length)
export function dismissDownloadPreview() {
  previews.value = previews.value.slice(1)
}

/** Present an already-staged file in the browser that requested it. */
export async function presentDownload(file: Omit<DownloadPreview, 'preview'>, download = false) {
  const preview = filePreview(file)
  if (!download && preview !== 'file') {
    if (previews.value.some((item) => item.id === file.id && item.url === file.url)) return
    previews.value = [...previews.value, { ...file, preview }]
    return
  }
  await downloadMedia(file.url, file.filename)
}

/** An Asset's site, named as the Asset is. */
export function presentSite(asset: AssetView) {
  const id = `site:${asset.id}`
  if (previews.value.some((item) => item.id === id)) return
  previews.value = [
    ...previews.value,
    {
      id,
      filename: assetLabel(asset),
      size: 0,
      mime: 'text/html',
      url: '',
      preview: 'site',
      asset,
    },
  ]
}

let received = new WeakMap<TerminalConnection, Set<string>>()

function firstMessage(connection: TerminalConnection, type: string, id: string) {
  const messages = received.get(connection) || new Set<string>()
  const key = `${type}:${id}`
  if (messages.has(key)) return false
  messages.add(key)
  if (messages.size > 256) messages.delete(messages.values().next().value!)
  received.set(connection, messages)
  return true
}

/** A file `canvas open` staged for the browser showing its terminal. */
export function receiveDownload(
  connection: TerminalConnection,
  message: Record<string, unknown>,
): boolean {
  if (message.type !== 'download') return false
  if (typeof message.id !== 'string' || !message.id || message.id.length > 256) return true
  let path: string
  try {
    path = `/api/downloads/${encodeURIComponent(message.id)}`
  } catch {
    return true
  }
  if (
    typeof message.url !== 'string' ||
    typeof message.filename !== 'string' ||
    !Number.isSafeInteger(message.size) ||
    (message.size as number) < 0 ||
    typeof message.mime !== 'string'
  )
    return true
  let url: URL
  try {
    url = apiUrl(message.url)
  } catch {
    return true
  }
  if (url.href !== apiUrl(path).href || url.search) return true
  if (!firstMessage(connection, message.type, message.id)) return true
  void presentDownload({
    id: message.id,
    filename: message.filename,
    size: message.size as number,
    mime: message.mime,
    sourcePreview: message.sourcePreview === true,
    url: path,
  }).catch(reportDownloadError)
  return true
}

export function disconnectDownloads(connection: TerminalConnection) {
  received.delete(connection)
}

export function clearDownloads() {
  received = new WeakMap()
  previews.value = []
}

export function reportDownloadError(reason: unknown) {
  notify.error(reason)
}
