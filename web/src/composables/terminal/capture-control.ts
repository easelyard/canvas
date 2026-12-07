// One control for what a window sends beyond the screen its viewers see: it is recorded, kept as
// a rolling dashcam, or streamed live, and a window is only ever one of these. One icon, one
// colour and one menu say which, for the header button and the card menu alike: every active
// state is red and its icon alone blinks, as a camera's record lamp does.
import { computed } from 'vue'
import type { DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue'
import { t } from '../../plugins/i18n'
import { useLiveControl } from './live-control'
import { useRecordingControl } from './recording-control'

export const captureIcons = {
  idle: 'i-lucide-circle-dot',
  normal: 'i-lucide-disc',
  dashcam: 'i-lucide-video',
  live: 'i-lucide-radio',
} as const

export type CaptureMode = keyof typeof captureIcons

export function useCaptureControl(
  window: () => { sourceId: string; spaceId: string; windowId: string },
  /** Whether it can begin now: the window is there and connected. */
  startable: () => boolean,
) {
  const recording = useRecordingControl(window, startable)
  const live = useLiveControl(window, startable)
  const mode = computed<CaptureMode>(() =>
    live.state.value ? 'live' : (recording.state.value?.mode ?? 'idle'),
  )
  const icon = computed(() => captureIcons[mode.value])
  const label = computed(() =>
    t(
      mode.value === 'live'
        ? 'terminal.live.on'
        : mode.value === 'normal'
          ? 'terminal.recording.recording'
          : mode.value === 'dashcam'
            ? 'terminal.recording.dashcamOn'
            : 'terminal.recording.title',
    ),
  )
  /** Its menu: while one runs, only what ends it or changes it; idle, every way to begin one. */
  const items = computed<DropdownMenuItem[][]>(() => {
    if (mode.value === 'live') return live.items.value
    if (mode.value !== 'idle') return recording.items.value
    return [...recording.items.value, ...live.items.value]
  })
  return { recording, live, mode, icon, label, items }
}
