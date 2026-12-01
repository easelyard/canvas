// The recording control of a terminal card: its state as a header button shows it, and the menu
// that changes it. One instance per card serves both the header button and, when the header has
// no place for it, its item in the card's menu.
import { computed, ref } from 'vue'
import type { DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue'
import { t } from '../../plugins/i18n'
import { confirmAction } from '../workspace/dialogs'
import { notify } from '../notify'
import { recordingFailure, recordWindow, windowRecording, type RecordingAction } from './recording'

export const recordingIcons = {
  idle: 'i-lucide-circle-dot',
  normal: 'i-lucide-disc',
  dashcam: 'i-lucide-cctv',
  input: 'i-lucide-keyboard',
} as const

export function useRecordingControl(
  window: () => { sourceId: string; spaceId: string; windowId: string },
  /** Whether a recording can start now: the window is there and connected. */
  startable: () => boolean,
) {
  const state = computed(() => windowRecording(window().sourceId, window().windowId))
  /** Whether the next recording keeps input as well; off again once one starts. */
  const input = ref(false)
  const busy = ref(false)
  const mode = computed(() => state.value?.mode ?? 'idle')
  const icon = computed(() => recordingIcons[mode.value])
  const label = computed(() =>
    t(
      mode.value === 'normal'
        ? 'terminal.recording.recording'
        : mode.value === 'dashcam'
          ? 'terminal.recording.dashcamOn'
          : 'terminal.recording.title',
    ),
  )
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
  /** A dashcam is saved or discarded as it stops; asked in a dialog, which shows a failure. */
  function stopDashcam() {
    const stop = (save: boolean) =>
      recordWindow(window(), { action: 'stop', save }).catch((reason) => {
        throw recordingFailure(reason)
      })
    void confirmAction({
      title: t('terminal.recording.stopDashcam'),
      button: t('terminal.recording.save'),
      submit: () => stop(true),
      alternative: {
        button: t('terminal.recording.discard'),
        danger: true,
        submit: () => stop(false),
      },
    })
  }
  const items = computed<DropdownMenuItem[][]>(() => {
    const disabled = busy.value
    if (mode.value === 'normal')
      return [
        [
          ...(state.value?.nearCap && !state.value.unlimited
            ? [
                {
                  label: t('terminal.recording.unlimited'),
                  icon: 'i-lucide-infinity',
                  disabled,
                  onSelect: () => void run({ action: 'unlimited' }),
                },
              ]
            : []),
          {
            label: t('terminal.recording.stop'),
            icon: 'i-lucide-square',
            disabled,
            onSelect: () => void run({ action: 'stop', save: true }),
          },
        ],
      ]
    if (mode.value === 'dashcam')
      return [
        [
          {
            label: t('terminal.recording.clip'),
            icon: 'i-lucide-scissors',
            disabled,
            onSelect: () => void run({ action: 'clip' }),
          },
          {
            label: t('terminal.recording.convert'),
            icon: recordingIcons.normal,
            disabled,
            onSelect: () => void run({ action: 'convert' }),
          },
        ],
        [
          {
            label: t('terminal.recording.stopMore'),
            icon: 'i-lucide-square',
            disabled,
            onSelect: stopDashcam,
          },
        ],
      ]
    const unavailable = disabled || !startable()
    return [
      [
        {
          label: t('terminal.recording.start'),
          icon: recordingIcons.normal,
          disabled: unavailable,
          onSelect: () => start('normal'),
        },
        {
          label: t('terminal.recording.startDashcam'),
          icon: recordingIcons.dashcam,
          disabled: unavailable,
          onSelect: () => start('dashcam'),
        },
      ],
      [
        {
          label: t('terminal.recording.input'),
          icon: recordingIcons.input,
          type: 'checkbox' as const,
          checked: input.value,
          onUpdateChecked: (checked: boolean) => (input.value = checked),
          // Ticking the box keeps the menu open for the start that follows.
          onSelect: (event: Event) => event.preventDefault(),
        },
      ],
    ]
  })
  return { state, mode, icon, label, items, unlimited: () => void run({ action: 'unlimited' }) }
}
