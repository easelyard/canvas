// What a window's own recording — a normal recording or a dashcam — is, and the requests that
// change it. A live stream is another mode of the same control (live-control.ts); the control
// composes both and says what the card shows.
import { computed, ref } from 'vue'
import { notify } from '../notify.ts'
import {
  recordingFailure,
  recordWindow,
  windowRecording,
  type RecordingAction,
} from './recording.ts'

export function useRecordingMode(
  window: () => { runtimeId: string; spaceId: string; windowId: string },
) {
  const state = computed(() => windowRecording(window().runtimeId, window().windowId))
  /** Whether the next recording keeps input as well; off again once one starts. */
  const input = ref(false)
  const busy = ref(false)
  async function run(request: RecordingAction) {
    if (busy.value) return
    busy.value = true
    try {
      await recordWindow(window(), request)
    } catch (reason) {
      notify.error(recordingFailure(reason))
    } finally {
      busy.value = false
    }
  }
  function start(mode: 'normal' | 'dashcam') {
    const keep = input.value
    input.value = false
    void run({ action: 'start', mode, input: keep })
  }
  /** Stops it, saving it unless discarded; the stop dialog shows a failure itself. */
  const stop = (discard: boolean) => recordWindow(window(), { action: 'stop', save: !discard })
  return {
    state,
    input,
    busy,
    start,
    stop,
    clip: () => void run({ action: 'clip' }),
    convert: () => void run({ action: 'convert' }),
    unlimited: () => void run({ action: 'unlimited' }),
  }
}
