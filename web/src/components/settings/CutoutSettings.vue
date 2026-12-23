<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import UFormField from '@nuxt/ui/components/FormField.vue'
import USlider from '@nuxt/ui/components/Slider.vue'
import { cutoutPosition, cutoutWidth } from '../../composables/display-cutout'
import { uiZoom } from '../../composables/ui-scale'
import SettingSelect from './SettingSelect.vue'

// Where this phone's camera covers the screen, and how much of a card header it takes.
const { t, n } = useI18n()
const positions = computed(() =>
  (['left', 'center', 'right'] as const).map((value) => ({ value, label: t(`settings.${value}`) })),
)
/** A header keeps room for its own controls beside the camera. */
const maximum = computed(() =>
  Math.max(
    0,
    Math.min(240, Math.min(window.screen.width, window.screen.height) - 176 * uiZoom.value),
  ),
)
const width = computed({
  get: () => Math.max(0, Math.min(cutoutWidth.value, maximum.value)),
  set: (value) => (cutoutWidth.value = value),
})
const widthLabel = computed(() => `${n(width.value)} px`)
</script>

<template>
  <SettingSelect v-model="cutoutPosition" :label="t('settings.position')" :items="positions" />
  <UFormField :label="t('settings.width')" :hint="widthLabel">
    <USlider
      v-model="width"
      class="w-full"
      :min="0"
      :max="maximum"
      :step="1"
      size="sm"
      :disabled="maximum === 0"
      :aria-label="t('settings.width')"
      :aria-valuetext="widthLabel"
    />
  </UFormField>
</template>
