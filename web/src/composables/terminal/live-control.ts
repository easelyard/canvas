// The live control of a terminal card: whether the window streams, and the requests that start
// and stop it, and the dialog that picks the server and the stream. A window is recorded or
// streamed, never both, so the recording control keeps starting a stream out while it records;
// the menu and the stop dialog of both modes are the recording control's.
import { computed, ref } from 'vue'
import { notify } from '../notify.ts'
import { liveFailure, streamWindow, windowLive } from './live.ts'

export function useLiveControl(
  window: () => { runtimeId: string; spaceId: string; windowId: string },
  /** Whether a stream can start now: the window is there and connected. */
  startable: () => boolean,
) {
  const state = computed(() => windowLive(window().runtimeId, window().windowId))
  /** Whether its dialog, which starts a stream or shows the one running, is open. */
  const dialog = ref(false)
  const busy = ref(false)
  function open() {
    if (startable()) dialog.value = true
  }
  async function start(server: string, stream?: string) {
    if (busy.value) return
    busy.value = true
    try {
      await streamWindow(window(), { action: 'start', server, stream })
    } catch (reason) {
      notify.error(liveFailure(reason))
      throw reason
    } finally {
      busy.value = false
    }
  }
  /** A failure belongs to the stop dialog that asked, which shows it. */
  async function stop() {
    if (busy.value) return
    busy.value = true
    try {
      await streamWindow(window(), { action: 'stop' })
    } finally {
      busy.value = false
    }
  }
  return { state, dialog, busy, open, start, stop }
}
