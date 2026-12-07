// The live control of a terminal card: whether the window streams, the menu entries that start
// and stop it, and the dialog that picks the server and the stream. A window is recorded or
// streamed, never both, so the record control keeps these entries out while it records.
import { computed, ref } from 'vue'
import type { DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue'
import { t } from '../../plugins/i18n'
import { notify } from '../notify'
import { liveFailure, streamWindow, windowLive } from './live'

export function useLiveControl(
  window: () => { sourceId: string; spaceId: string; windowId: string },
  /** Whether a stream can start now: the window is there and connected. */
  startable: () => boolean,
) {
  const state = computed(() => windowLive(window().sourceId, window().windowId))
  /** Whether its dialog, which starts a stream or shows the one running, is open. */
  const dialog = ref(false)
  const busy = ref(false)
  const icon = 'i-lucide-radio'
  const label = computed(() => t(state.value ? 'terminal.live.on' : 'terminal.live.title'))
  function open() {
    dialog.value = true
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
  async function stop() {
    if (busy.value) return
    busy.value = true
    try {
      await streamWindow(window(), { action: 'stop' })
    } catch (reason) {
      notify.error(liveFailure(reason))
    } finally {
      busy.value = false
    }
  }
  const items = computed<DropdownMenuItem[][]>(() =>
    state.value
      ? [
          [
            {
              label: t('terminal.live.stop'),
              icon: 'i-lucide-square',
              disabled: busy.value,
              onSelect: () => void stop(),
            },
          ],
        ]
      : [
          [
            {
              label: t('terminal.live.start'),
              icon,
              disabled: busy.value || !startable(),
              onSelect: open,
            },
          ],
        ],
  )
  return { state, dialog, busy, icon, label, items, open, start, stop }
}
