// The recording of a terminal card: the state it shows and the menu that starts and stops it.
// Stopping a recording or a dashcam asks in one dialog, which shows how long it has run and how
// large it is before it is saved or discarded. One instance per card serves both the card's menu
// and the stop dialog.
import { computed, ref } from 'vue'
import type { DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue'
import { t } from '../../plugins/i18n'
import { notify } from '../notify'
import { recordingFailure, recordWindow, windowRecording, type RecordingAction } from './recording'

export const recordingIcons = {
  normal: 'i-lucide-disc',
  dashcam: 'i-lucide-video',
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
  /** Whether the stop dialog, which asks whether to save what the window recorded, is open. */
  const stopOpen = ref(false)
  const mode = computed(() => state.value?.mode ?? 'idle')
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
  const stopItem = {
    label: t('terminal.recording.stop'),
    icon: 'i-lucide-square',
    onSelect: () => (stopOpen.value = true),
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
          { ...stopItem, disabled },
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
        [{ ...stopItem, disabled }],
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
  return {
    state,
    mode,
    busy,
    stopOpen,
    items,
    stop,
    unlimited: () => void run({ action: 'unlimited' }),
  }
}
