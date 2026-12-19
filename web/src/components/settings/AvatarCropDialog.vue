<script setup lang="ts">
import { computed, reactive, useTemplateRef } from 'vue'
import { clamp, useObjectUrl } from '@vueuse/core'
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import UModal from '../CanvasModal.vue'
import { photoAvatar } from '../../composables/workspace/device'
import { notify } from '../../composables/notify'

const props = defineProps<{ file: File }>()
const emit = defineEmits<{ close: [photo?: string] }>()
const { t } = useI18n()
const src = useObjectUrl(props.file)
const image = useTemplateRef('image')
const corners = [
  [-1, -1],
  [1, -1],
  [1, 1],
  [-1, 1],
] as const

// Keep the square in image pixels. Its percentages stay valid through zoom and rotation.
const crop = reactive({ x: 0, y: 0, size: 0 })
let width = 0,
  height = 0
function loaded() {
  width = image.value!.naturalWidth
  height = image.value!.naturalHeight
  if (!width || !height) return failed()
  const size = Math.min(width, height)
  place((width - size) / 2, (height - size) / 2, size)
}
const selection = computed(() => ({
  left: (crop.x / width) * 100 + '%',
  top: (crop.y / height) * 100 + '%',
  width: (crop.size / width) * 100 + '%',
  height: (crop.size / height) * 100 + '%',
}))
function place(x: number, y: number, size = crop.size) {
  crop.size = size
  crop.x = clamp(x, 0, width - size)
  crop.y = clamp(y, 0, height - size)
}

// Keep the handles apart even when the app is zoomed in.
function boundSize(value: number, limit: number) {
  return clamp(value, Math.min(limit, (36 * width) / image.value!.clientWidth), limit)
}

let drag: ((event: PointerEvent) => void) | undefined
function start(e: PointerEvent, sx = 0, sy = 0) {
  if (e.button !== 0 || !e.isPrimary || !crop.size) return
  const scale = width / image.value!.getBoundingClientRect().width
  const { x, y, size } = crop
  const area = e.currentTarget as HTMLElement
  area.setPointerCapture(e.pointerId)
  drag = (event) => {
    if (event.pointerId !== e.pointerId) return
    const dx = (event.clientX - e.clientX) * scale
    const dy = (event.clientY - e.clientY) * scale
    if (!sx) return place(x + dx, y + dy, size)
    // Resize about the opposite corner, even if the pointer crosses an edge.
    const limit = Math.min(sx < 0 ? x + size : width - x, sy < 0 ? y + size : height - y)
    const delta = (dx * sx + dy * sy) / 2
    const next = boundSize(size + delta, limit)
    place(sx < 0 ? x + size - next : x, sy < 0 ? y + size - next : y, next)
  }
}
function key(e: KeyboardEvent) {
  if (e.metaKey || e.ctrlKey || e.altKey) return
  const scale = width / image.value!.getBoundingClientRect().width
  const step = (e.shiftKey ? 10 : 1) * scale
  const { x, y, size } = crop
  if (e.key === 'ArrowLeft') place(x - step, y)
  else if (e.key === 'ArrowRight') place(x + step, y)
  else if (e.key === 'ArrowUp') place(x, y - step)
  else if (e.key === 'ArrowDown') place(x, y + step)
  else if (['+', '=', '-'].includes(e.key)) {
    const limit = Math.min(width, height)
    const next = boundSize(size + ((e.key === '-' ? -1 : 1) * limit) / 20, limit)
    place(x + (size - next) / 2, y + (size - next) / 2, next)
  } else return
  e.preventDefault()
}
function failed() {
  notify.error(t('settings.deviceError'))
  emit('close')
}
function done() {
  try {
    emit('close', photoAvatar(image.value!, crop.x, crop.y, crop.size))
  } catch {
    failed()
  }
}
</script>

<template>
  <UModal :title="t('settings.cropAvatar')">
    <template #body>
      <div
        class="relative mx-auto touch-none select-none"
        :style="
          crop.size > 0 && {
            maxWidth: `calc(max(6rem, var(--dialog-frame-height) - 14rem) * ${width / height})`,
          }
        "
        @pointermove="drag?.($event)"
        @lostpointercapture="drag = undefined"
      >
        <img
          ref="image"
          :src="src"
          alt=""
          class="w-full rounded-md"
          draggable="false"
          @load="loaded"
          @error="failed"
        />
        <template v-if="crop.size">
          <div class="absolute inset-0 overflow-hidden rounded-md">
            <div class="crop-mask absolute rounded-full" :style="selection" />
          </div>
          <div
            tabindex="0"
            role="group"
            :aria-label="t('settings.cropAvatar')"
            :aria-description="t('settings.cropKeys')"
            class="absolute cursor-move focus-visible:outline-2 focus-visible:outline-primary"
            :style="selection"
            @pointerdown.self="start"
            @keydown="key"
          >
            <span
              v-for="([sx, sy], index) in corners"
              :key="index"
              class="absolute flex size-8 -translate-x-1/2 -translate-y-1/2 items-center justify-center"
              :class="[
                sx < 0 ? 'left-0' : 'left-full',
                sy < 0 ? 'top-0' : 'top-full',
                sx === sy ? 'cursor-nwse-resize' : 'cursor-nesw-resize',
              ]"
              @pointerdown="start($event, sx, sy)"
            >
              <i class="size-2.5 rounded-full border border-scene-strong bg-paper shadow-sm" />
            </span>
          </div>
        </template>
      </div>
    </template>
    <template #footer>
      <UButton color="neutral" variant="outline" @click="emit('close')">
        {{ t('common.cancel') }}
      </UButton>
      <UButton :disabled="!crop.size" @click="done">{{ t('common.done') }}</UButton>
    </template>
  </UModal>
</template>

<style scoped>
.crop-mask {
  border: 1px dashed var(--paper);
  box-shadow: 0 0 0 100vmax color-mix(in srgb, var(--ui-color-neutral-950) 50%, transparent);
}
</style>
