// A window's recording as this browser sees it, and the requests that change it. Whether a window is
// recorded is the server's to say, to every browser on the window; like capture state, it arrives
// on the window's channel and is kept here by window, for every card that shows it.
import { shallowReactive } from 'vue'
import type { RecordingDescriptor, RecordingStop } from '../../../../shared/recording.ts'
import { blobUrl } from '../../../../shared/blob-url.ts'
import { ApiError, api, segment } from '../../api/api.ts'
import { t } from '../../plugins/i18n.ts'
import { useViewStore } from '../../stores/view.ts'
import { downloadMedia } from '../files/media.ts'
import { reportDownloadError } from '../files/downloads.ts'

const recordings = shallowReactive(new Map<string, RecordingDescriptor>())
const key = (runtimeId: string, windowId: string) => `${runtimeId}/${windowId}`

export const windowRecording = (runtimeId: string, windowId: string) =>
  recordings.get(key(runtimeId, windowId))

const isDescriptor = (value: unknown): value is RecordingDescriptor => {
  const recording = value as RecordingDescriptor
  return (
    !!recording &&
    typeof recording === 'object' &&
    (recording.mode === 'normal' || recording.mode === 'dashcam') &&
    Number.isFinite(recording.startedAt) &&
    typeof recording.input === 'boolean' &&
    Number.isSafeInteger(recording.bytes) &&
    Number.isSafeInteger(recording.ms)
  )
}

export function receiveRecording(
  runtimeId: string,
  windowId: string,
  message: Record<string, unknown>,
): boolean {
  if (message.type !== 'recording') return false
  if (message.recording === null) recordings.delete(key(runtimeId, windowId))
  else if (isDescriptor(message.recording))
    recordings.set(key(runtimeId, windowId), message.recording)
  return true
}
/** A window that is gone, or every window of a connection, records nothing any more. */
export function removeRecordings(runtimeId: string, windowId?: string) {
  if (windowId !== undefined) return void recordings.delete(key(runtimeId, windowId))
  for (const entry of [...recordings.keys()])
    if (entry.startsWith(runtimeId + '/')) recordings.delete(entry)
}
/** Another account or instance: none of these windows are its. */
export function clearRecordings() {
  recordings.clear()
}

export type RecordingAction =
  | { action: 'start'; mode: 'normal' | 'dashcam'; input: boolean }
  | { action: 'stop'; save: boolean }
  | { action: 'clip' }
  | { action: 'convert' }
  | { action: 'unlimited' }

/**
 * Asks the server to change a window's recording. A save this browser asked for, here with no
 * Assets to show it, is downloaded as well; every browser hears of it as a new Asset otherwise.
 */
export async function recordWindow(
  window: { runtimeId: string; spaceId: string; windowId: string },
  request: RecordingAction,
) {
  const path = `/api/runtimes/${segment(window.runtimeId)}/spaces/${segment(window.spaceId)}/windows/${segment(window.windowId)}/recording`
  const result = await api<RecordingStop | { ok: boolean }>(path, {
    method: 'POST',
    body: JSON.stringify(request),
  })
  if ('asset' in result && !useViewStore().features.includes('assets'))
    void downloadMedia(
      blobUrl({ hash: result.asset.hash, filename: result.asset.name }),
      result.asset.name,
    ).catch(reportDownloadError)
}

/** Why the server refused, by its code, in this browser's language. */
const refusals: Record<string, string> = {
  'recording-active': 'terminal.recording.active',
  'recording-disk-full': 'terminal.recording.diskFull',
  'recording-unavailable': 'terminal.recording.unavailable',
}
/** A refused request, said in this browser's language where the server names why. */
export function recordingFailure(reason: unknown) {
  const code = reason instanceof ApiError && (reason.body as { code?: string } | undefined)?.code
  return code && refusals[code] ? new Error(t(refusals[code])) : reason
}
