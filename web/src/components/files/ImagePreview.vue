<script setup lang="ts">
import { computed, ref, shallowRef, useTemplateRef } from 'vue'
import { useTimeoutFn } from '@vueuse/core'
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import UTheme from '@nuxt/ui/components/Theme.vue'
import { vCardControl } from '../../composables/canvas/card-control'
import { usePanZoom } from '../../composables/files/pan-zoom'
import { useMobileLayout } from '../../composables/mobile-layout'
import { maximumScale, type Size } from '../../utils/files/image-zoom'
import ActualSizeIcon from '../ActualSizeIcon.vue'

const { readOnly } = defineProps<{ src: string; alt: string; readOnly?: boolean }>()
const emit = defineEmits<{ loaded: [width: number, height: number]; failed: [] }>()
const { t, n } = useI18n()
const touch = useMobileLayout()
const viewport = useTemplateRef<HTMLElement>('viewport')
const natural = shallowRef<Size>()
const { ready, presets, scale, minimumScale, fitted, canPan, dragging, pan, style, show, zoomBy } =
  usePanZoom(viewport, natural, () => !!readOnly)
function loaded(event: Event) {
  const { naturalWidth: width, naturalHeight: height } = event.currentTarget as HTMLImageElement
  // The same picture loads again when its ticket is renewed.
  if (natural.value || !width || !height) return
  natural.value = { width, height }
  emit('loaded', width, height)
}

const percent = (value: number) =>
  n(value, { style: 'percent', maximumFractionDigits: value < 0.1 ? 1 : 0 })
const percentage = computed(() => percent(scale.value))
const nextPreset = computed(() => {
  // A dialog sized to the image can differ by a fraction of a pixel after layout.
  const at = (value: number) => percentage.value === percent(value)
  if (at(presets.value.fit)) {
    if (!at(presets.value.cover)) return 'cover'
    if (!at(1)) return 'actual'
    return
  }
  return at(presets.value.cover) && !at(1) ? 'actual' : 'fit'
})
const presetIcons = {
  fit: 'i-lucide-fullscreen',
  cover: 'i-lucide-expand',
  actual: ActualSizeIcon,
}
const nextLabel = computed(() => t(`panels.image.${nextPreset.value ?? 'fit'}`))

/** Whether the controls show: with the pointer over the picture, and a while after it leaves,
 *  so it can be reached; on a touch screen, until a tap outside them. As a video's own controls. */
const controlsShown = ref(true)
/** A short rest before the bar goes, as a player waits before hiding its controls. */
const hideControls = useTimeoutFn(() => (controlsShown.value = false), 1500, { immediate: false })
function showControls() {
  hideControls.stop()
  controlsShown.value = true
}
function hideControlsSoon() {
  if (!touch.value) hideControls.start()
}
</script>

<template>
  <div class="image-preview-viewer" :class="{ 'image-preview-touch': touch }">
    <div
      ref="viewport"
      class="image-preview-viewport"
      :class="{ 'can-pan': canPan, dragging }"
      :data-scale="scale"
      :data-fit="fitted"
      :data-pan-x="pan.x"
      :data-pan-y="pan.y"
      @pointerenter="showControls"
      @pointerleave="hideControlsSoon"
      @dragstart.prevent
      @contextmenu.stop
    >
      <img
        class="download-preview-image"
        :src="src"
        :alt="alt"
        :style="style"
        draggable="false"
        @load="loaded"
        @error="emit('failed')"
      />
    </div>
    <div
      v-if="ready && !readOnly"
      v-card-control
      class="image-preview-tools"
      :class="{ hidden: !controlsShown }"
      role="toolbar"
      :aria-label="t('panels.image.zoom')"
      @mousedown.prevent
      @pointerenter="showControls"
      @pointerleave="hideControlsSoon"
      @focusin="showControls"
    >
      <UTheme
        :props="{
          button: {
            color: 'neutral',
            variant: 'ghost',
            square: true,
            class: touch ? 'touch-target' : undefined,
          },
        }"
      >
        <UButton
          icon="i-lucide-minus"
          :aria-label="t('panels.image.zoomOut')"
          :title="t('panels.image.zoomOut')"
          :disabled="scale <= minimumScale + 0.00001"
          @click="zoomBy(1 / 1.25)"
        />
        <UButton
          :icon="presetIcons[nextPreset ?? 'fit']"
          :aria-label="nextLabel"
          :aria-description="`${t('panels.image.scale')} ${percentage}`"
          :title="nextLabel"
          :disabled="!nextPreset"
          @click="nextPreset && show(nextPreset)"
        >
          <span class="image-preview-scale min-w-10 text-center text-xs text-muted tabular-nums">
            {{ percentage }}
          </span>
        </UButton>
        <UButton
          icon="i-lucide-plus"
          :aria-label="t('panels.image.zoomIn')"
          :title="t('panels.image.zoomIn')"
          :disabled="scale >= maximumScale"
          @click="zoomBy(1.25)"
        />
      </UTheme>
    </div>
  </div>
</template>

<style scoped>
.image-preview-viewer {
  position: relative;
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  min-height: 0;
  width: 100%;
  overflow: hidden;
}
.image-preview-viewport {
  position: relative;
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  touch-action: none;
  user-select: none;
  -webkit-user-select: none;
  cursor: zoom-in;
}
.image-preview-viewport.can-pan {
  cursor: grab;
}
.image-preview-viewport.dragging {
  cursor: grabbing;
}
.download-preview-image {
  position: absolute;
  left: 50%;
  top: 50%;
  display: block;
  max-width: none;
  max-height: none;
  flex: none;
  object-fit: fill;
  user-select: none;
  -webkit-user-select: none;
  -webkit-user-drag: none;
  transform-origin: 0 0;
}
/* The bar floats over the picture's bottom edge, as a video's controls do: the picture fills the
   whole content, and the bar takes no height from it. It rests on a ground of its own so the
   controls read over any picture, and goes when the pointer does. */
.image-preview-tools {
  position: absolute;
  left: 50%;
  bottom: 0.5rem;
  z-index: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 0.25rem;
  padding: 0.25rem;
  translate: -50% 0;
  border: 1px solid var(--ui-border);
  border-radius: calc(var(--ui-radius) * 2);
  background: color-mix(in oklab, var(--ui-bg-muted) 88%, transparent);
  backdrop-filter: blur(12px);
  box-shadow: var(--shadow-sm);
  touch-action: manipulation;
  transition:
    opacity var(--duration) ease,
    translate var(--duration) ease;
}
.image-preview-tools.hidden {
  opacity: 0;
  translate: -50% 0.25rem;
  pointer-events: none;
}
@media (prefers-reduced-motion: reduce) {
  .image-preview-tools {
    transition: none;
  }
}
</style>
