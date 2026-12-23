// A window's recording as this browser sees it, and the requests that change it. Whether a window is
// recorded is the server's to say, to every browser on the window; like capture state, it arrives
// on the window's channel and is kept here by window, for every card that shows it.
import type { RecordingDescriptor, RecordingStop } from '../../../../shared/recording.ts'
import { blobUrl } from '../../../../shared/blob-url.ts'
import { api, segment } from '../../api/api.ts'
import { useViewStore } from '../../stores/view.ts'
import { downloadMedia } from '../files/media.ts'
import { reportDownloadError } from '../files/downloads.ts'
import { refusal } from './refusal.ts'
import { createWindowState } from './window-state.ts'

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

export const recordings = createWindowState('recording', ({ recording }) =>
  recording === null || isDescriptor(recording) ? recording : undefined,
)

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
export async function recordWindow(window: { terminalId: string }, request: RecordingAction) {
  const path = `/api/terminals/${segment(window.terminalId)}/recording`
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
  'live-active': 'terminal.live.active',
  'recording-disk-full': 'terminal.recording.diskFull',
  'recording-unavailable': 'terminal.recording.unavailable',
}
export const recordingFailure = (reason: unknown) => refusal(reason, refusals)
