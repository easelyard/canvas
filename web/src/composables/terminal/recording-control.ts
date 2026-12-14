// One control for what a window sends beyond the screen its viewers see: it is recorded, kept as
// a rolling dashcam, or streamed live, and a window is only ever one of these. One icon, one
// colour, one menu and one stop dialog say which, for the header button and the card menu alike:
// every active state is red and its icon alone blinks, as a camera's record lamp does. The menu
// says how long the running mode has run, and how large what it records is; the stop dialog asks
// every mode the same way to stop, and only the recorded ones whether to keep or discard.
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import type { DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue'
import { t } from '../../plugins/i18n.ts'
import { clock } from '../../utils/duration.ts'
import { formatBytes } from '../../utils/files/bytes.ts'
import { useLiveControl } from './live-control.ts'
import { useRecordingMode } from './recording-mode.ts'

export const recordingIcons = {
  idle: 'i-lucide-circle-dot',
  normal: 'i-lucide-disc',
  dashcam: 'i-lucide-video',
  live: 'i-lucide-radio',
  input: 'i-lucide-keyboard',
} as const

export type RecordingMode = 'normal' | 'dashcam' | 'live'
export type RecordingKind = RecordingMode | 'idle'

/** What the control shows while a mode runs: how long, and, recorded, how large. */
export interface RecordingView {
  mode: RecordingMode
  ms: number
  /** A live stream has no size here: the server it goes to holds what is sent. */
  bytes?: number
}

export function useRecordingControl(
  window: () => { runtimeId: string; spaceId: string; windowId: string },
  /** Whether a mode can begin now: the window is there and connected. */
  startable: () => boolean,
) {
  const record = useRecordingMode(window)
  const live = useLiveControl(window, startable)
  const { n } = useI18n()
  const kind = computed<RecordingKind>(() =>
    live.state.value ? 'live' : (record.state.value?.mode ?? 'idle'),
  )
  const view = computed<RecordingView | undefined>(() => {
    const stream = live.state.value
    if (stream)
      return {
        mode: 'live',
        // A server older than this frontend sends no elapsed time; the start it did send serves.
        ms: Number.isFinite(stream.ms) ? stream.ms : Math.max(0, Date.now() - stream.startedAt),
      }
    const running = record.state.value
    return running ? { mode: running.mode, ms: running.ms, bytes: running.bytes } : undefined
  })
  const icon = computed(() => recordingIcons[kind.value])
  const label = computed(() =>
    t(
      kind.value === 'live'
        ? 'terminal.live.on'
        : kind.value === 'normal'
          ? 'terminal.recording.recording'
          : kind.value === 'dashcam'
            ? 'terminal.recording.dashcamOn'
            : 'terminal.recording.title',
    ),
  )
  const input = computed(() => !!record.state.value?.input)
  const nearCap = computed(() => !!record.state.value?.nearCap && !record.state.value.unlimited)
  const busy = computed(() => record.busy.value || live.busy.value)
  /** Whether the stop dialog, which asks every mode the same way, is open. */
  const stopOpen = ref(false)
  /** Stops the running mode; a recording asks whether to keep it, a stream is only stopped. */
  const stop = (discard: boolean) => (kind.value === 'live' ? live.stop() : record.stop(discard))
  const items = computed<DropdownMenuItem[][]>(() => {
    const running = view.value
    if (!running) {
      const unavailable = busy.value || !startable()
      return [
        [
          {
            label: t('terminal.recording.start'),
            icon: recordingIcons.normal,
            disabled: unavailable,
            onSelect: () => record.start('normal'),
          },
          {
            label: t('terminal.recording.startDashcam'),
            icon: recordingIcons.dashcam,
            disabled: unavailable,
            onSelect: () => record.start('dashcam'),
          },
        ],
        [
          {
            label: t('terminal.recording.input'),
            icon: recordingIcons.input,
            type: 'checkbox' as const,
            checked: record.input.value,
            onUpdateChecked: (checked: boolean) => (record.input.value = checked),
            // Ticking the box keeps the menu open for the start that follows.
            onSelect: (event: Event) => event.preventDefault(),
          },
        ],
        [
          {
            label: t('terminal.live.start'),
            icon: recordingIcons.live,
            disabled: unavailable,
            onSelect: live.open,
          },
        ],
      ]
    }
    // The menu says what runs before it says what ends it: a person reads the time, then acts.
    const status: DropdownMenuItem = {
      type: 'label',
      label: `${label.value} · ${clock(running.ms)}${
        running.bytes === undefined ? '' : ` · ${formatBytes(running.bytes, n)}`
      }`,
    }
    const stopItem: DropdownMenuItem = {
      label: t('terminal.recording.stop'),
      icon: 'i-lucide-square',
      disabled: busy.value,
      onSelect: () => (stopOpen.value = true),
    }
    if (running.mode === 'normal')
      return [
        [status],
        [
          ...(nearCap.value
            ? [
                {
                  label: t('terminal.recording.unlimited'),
                  icon: 'i-lucide-infinity',
                  disabled: busy.value,
                  onSelect: record.unlimited,
                },
              ]
            : []),
          stopItem,
        ],
      ]
    if (running.mode === 'dashcam')
      return [
        [status],
        [
          {
            label: t('terminal.recording.clip'),
            icon: 'i-lucide-scissors',
            disabled: busy.value,
            onSelect: record.clip,
          },
          {
            label: t('terminal.recording.convert'),
            icon: recordingIcons.normal,
            disabled: busy.value,
            onSelect: record.convert,
          },
        ],
        [stopItem],
      ]
    return [[status], [stopItem]]
  })
  return {
    record,
    live,
    kind,
    view,
    icon,
    label,
    input,
    nearCap,
    busy,
    items,
    stopOpen,
    stop,
    unlimited: record.unlimited,
  }
}
