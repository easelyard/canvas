import type { TerminalConnection } from '../../utils/terminal/terminal-channels.ts'
import { computed, shallowRef } from 'vue'
import { apiUrl } from '../../api/api.ts'
import { notify } from '../notify.ts'
import { readAsset } from './assets.ts'
import { downloadMedia } from './media.ts'
import { filePreview, type FilePreview } from '../../utils/files/file-preview.ts'
import { assetFileName, type AssetFileView, type AssetView } from '../../../../shared/assets.ts'
import { blobUrl } from '../../../../shared/blob-url.ts'
import { assetLabel } from './assets.ts'

export interface DownloadPreview {
  id: string
  filename: string
  size: number
  mime: string
  originPreview?: boolean
  /** An Asset's site shows in place of a file; a file with no preview shows only after a step. */
  preview: FilePreview | 'site'
  url: string
  /** The Asset the file is of, at `path`, so a page of its site can show the site, and a step
   * can reach the files beside it. */
  asset?: AssetView
  path?: string
  /** The page an Asset's site opens at, else its own entry. */
  entry?: string
  /** The preview it stepped from, so the dialog stays the same one. */
  group?: string
}

const previews = shallowRef<DownloadPreview[]>([])
export const downloadPreview = computed(() => previews.value[0])
export const downloadPreviewCount = computed(() => previews.value.length)
export function previewVideo(item: DownloadPreview) {
  if (item === downloadPreview.value)
    previews.value = [{ ...item, preview: 'video' }, ...previews.value.slice(1)]
}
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

/** A file of an Asset as a preview shows it, wherever it is opened from. */
export function assetFilePreview(
  asset: AssetView,
  file: AssetFileView,
): Omit<DownloadPreview, 'preview'> {
  const filename = assetFileName(file.path)
  return {
    id: `${asset.id}:${file.path}:${file.current.version}`,
    filename,
    size: file.current.size,
    mime: file.mime,
    url: blobUrl({ hash: file.current.hash, filename }),
    asset,
    path: file.path,
  }
}

/** The preview shown steps to another file of its Asset, in the same dialog, whatever it is. */
export function stepDownloadPreview(file: AssetFileView) {
  const [current, ...rest] = previews.value
  if (!current?.asset) return
  const next = assetFilePreview(current.asset, file)
  previews.value = [
    { ...next, preview: filePreview(next), group: current.group ?? current.id },
    ...rest,
  ]
}

/** An Asset's site, named as the Asset is, from `entry` or the page it opens at. */
export function presentSite(asset: AssetView, entry?: string) {
  readAsset(asset)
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
      ...(entry ? { entry } : {}),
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
    originPreview: message.originPreview === true,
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
