<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import SegmentedControl from '../SegmentedControl.vue'
import ZoomStepper from '../ZoomStepper.vue'
import SettingRow from '../settings/SettingRow.vue'
import { useMobileLayout } from '../../composables/mobile-layout'
import {
  defaultTerminalSettings,
  type TerminalOverrides,
  type TerminalSettings,
} from '../../composables/terminal/terminal-settings'
import { contentZoomLimits } from '../../composables/canvas/content-zoom'
import { touchModes } from '../../utils/terminal/terminal-touch'

const { modelValue, defaults } = defineProps<{
  modelValue: TerminalOverrides
  defaults?: TerminalSettings
  showZoom?: boolean
}>()
const emit = defineEmits<{ 'update:modelValue': [value: TerminalOverrides] }>()
const { t } = useI18n()
const touch = useMobileLayout()
const rows = computed(() =>
  [
    {
      key: 'rightClick' as const,
      label: t('terminal.settings.rightClick'),
      items: [
        { value: 'menu', label: t('terminal.settings.paneMenu') },
        { value: 'terminal', label: t('terminal.settings.sendToTerminal') },
      ],
    },
    {
      key: 'shiftPaste' as const,
      label: t('terminal.settings.shiftPaste'),
      items: [
        { value: 'paste', label: t('terminal.settings.paste') },
        { value: 'terminal', label: t('terminal.settings.sendToTerminal') },
      ],
    },
    {
      key: 'mouseHover' as const,
      label: t('terminal.settings.mouseHover'),
      items: [
        { value: 'true', label: t('terminal.settings.followProgram') },
        { value: 'false', label: t('terminal.settings.hoverOff') },
      ],
    },
    ...(touch.value
      ? [
          {
            key: 'touchMode' as const,
            label: t('terminal.settings.touchMode'),
            items: touchModes.map(({ value, label }) => ({ value, label: t(label) })),
          },
        ]
      : []),
    {
      key: 'programCopy' as const,
      label: t('terminal.settings.programCopy'),
      items: [
        { value: 'allow', label: t('terminal.settings.allow') },
        { value: 'gesture', label: t('terminal.settings.afterGesture') },
      ],
    },
  ].map((row) => ({
    ...row,
    // "Default" has no value of its own: the option it stands for is marked faintly.
    value: modelValue[row.key] === undefined ? '__default' : String(modelValue[row.key]),
    inherited: defaults ? String(defaults[row.key]) : undefined,
    items: defaults
      ? [{ value: '__default', label: t('terminal.settings.inherit') }, ...row.items]
      : row.items,
  })),
)
function update(key: Exclude<keyof TerminalSettings, 'maximizedZoom'>, value: string) {
  const next = { ...modelValue }
  if (value === '__default') delete next[key]
  else Object.assign(next, { [key]: key === 'mouseHover' ? value === 'true' : value })
  emit('update:modelValue', next)
}
</script>

<template>
  <div class="grid gap-4">
    <SettingRow v-for="row in rows" :key="row.key" :label="row.label">
      <SegmentedControl
        :model-value="row.value"
        :items="row.items"
        :label="row.label"
        :inherited="row.value === '__default' ? row.inherited : undefined"
        @update:model-value="(value) => update(row.key, value)"
      />
    </SettingRow>
    <SettingRow v-if="showZoom" :label="t('terminal.settings.defaultZoom')">
      <ZoomStepper
        :model-value="modelValue.maximizedZoom ?? defaultTerminalSettings.maximizedZoom"
        :range="contentZoomLimits"
        :label="t('terminal.settings.defaultZoom')"
        @update:model-value="
          (value) => emit('update:modelValue', { ...modelValue, maximizedZoom: value })
        "
        @reset="
          emit('update:modelValue', {
            ...modelValue,
            maximizedZoom: defaultTerminalSettings.maximizedZoom,
          })
        "
      />
    </SettingRow>
  </div>
</template>
