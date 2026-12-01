<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import UFormField from '@nuxt/ui/components/FormField.vue'
import USwitch from '@nuxt/ui/components/Switch.vue'
import SegmentedControl from '../SegmentedControl.vue'
import { settingsField } from '../../utils/settings/settings-field'
import type { CliSettings } from '../../../../shared/settings'
import { useViewStore } from '../../stores/view'

// What a connection's terminals may do through the Canvas CLI: the instance's defaults, or with
// `defaults`, one connection's own answers, each of which may follow its default. Assets and
// Automation show only while this browser has those Features.
const props = defineProps<{ modelValue: Partial<CliSettings>; defaults?: CliSettings }>()
const emit = defineEmits<{ 'update:modelValue': [value: Partial<CliSettings>] }>()
const { t } = useI18n()
const view = useViewStore()
type Key = keyof CliSettings
const DEFAULT = '__default'
const rows = computed(() => {
  const switches = [
    { value: 'true', label: t('settings.cliOn') },
    { value: 'false', label: t('settings.cliOff') },
  ]
  return (
    [
      { key: 'filePreview', label: t('settings.cliFilePreview') },
      { key: 'webPreview', label: t('settings.cliWebPreview') },
      ...(view.features.includes('assets')
        ? [
            {
              key: 'assets',
              label: t('assets.title'),
              items: (['none', 'connection', 'all'] as const).map((value) => ({
                value,
                label: t(`settings.cliAssets.${value}`),
              })),
            },
          ]
        : []),
      ...(view.features.includes('automation')
        ? [{ key: 'automation', label: t('automation.title') }]
        : []),
    ] as Array<{ key: Key; label: string; items?: Array<{ value: string; label: string }> }>
  ).map((row) => ({
    ...row,
    // As for terminals: "Default" has no value of its own; the option it stands for is marked.
    value: props.modelValue[row.key] === undefined ? DEFAULT : String(props.modelValue[row.key]),
    inherited: props.defaults ? String(props.defaults[row.key]) : undefined,
    items: [
      ...(props.defaults ? [{ value: DEFAULT, label: t('terminal.settings.inherit') }] : []),
      ...(row.items ?? switches),
    ],
  }))
})
function update(key: Key, value: string | boolean) {
  const next = { ...props.modelValue }
  if (value === DEFAULT) delete next[key]
  else Object.assign(next, { [key]: key === 'assets' ? value : value === true || value === 'true' })
  emit('update:modelValue', next)
}
</script>

<template>
  <UFormField
    v-for="row in rows"
    :key="row.key"
    :label="row.label"
    orientation="horizontal"
    :ui="settingsField"
  >
    <!-- A default that is on or off is a switch; anything that may follow a default is segmented. -->
    <USwitch
      v-if="!defaults && row.key !== 'assets'"
      :model-value="row.value === 'true'"
      :aria-label="row.label"
      @update:model-value="(value) => update(row.key, value)"
    />
    <SegmentedControl
      v-else
      :model-value="row.value"
      :items="row.items"
      :label="row.label"
      :inherited="row.value === DEFAULT ? row.inherited : undefined"
      @update:model-value="(value) => update(row.key, value)"
    />
  </UFormField>
</template>
