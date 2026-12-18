<script setup lang="ts">
import { vCardControl } from '../../composables/canvas/card-control'
import { useI18n } from 'vue-i18n'
import { useMobileLayout } from '../../composables/mobile-layout'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import UButton from '@nuxt/ui/components/Button.vue'
import UTheme from '@nuxt/ui/components/Theme.vue'

const { t, n } = useI18n()
const touch = useMobileLayout()

const props = defineProps<{ id: string; src: string; alt: string; readOnly?: boolean }>()
const emit = defineEmits<{
  loaded: [id: string, width: number, height: number]
  failed: [id: string]
}>()
const viewport = ref<HTMLElement>()
/** Whether the controls show: with the pointer over the picture, and a while after it leaves,
 *  so it can be reached; on a touch screen, until a tap outside them. As a video's own controls. */
const controlsShown = ref(true)
const natural = ref({ width: 0, height: 0 })
const bounds = ref({ width: 0, height: 0 })
const pan = ref({ x: 0, y: 0 })
const dragging = ref(false)
const ready = computed(
  () => natural.value.width > 0 && bounds.value.width > 0 && bounds.value.height > 0,
)
const maximumScale = 8
const scales = computed(() => {
  const width = ready.value ? bounds.value.width / natural.value.width : 1
  const height = ready.value ? bounds.value.height / natural.value.height : 1
  const fit = Math.min(maximumScale, width, height)
  // Open small images at native size. Explicit Fit and Fill may enlarge them.
  return {
    auto: Math.min(1, fit),
    fit,
    cover: Math.min(maximumScale, Math.max(width, height)),
    actual: 1,
  }
})
type Preset = keyof typeof scales.value
const preset = ref<Preset | number>('auto')
const scale = computed(() =>
  typeof preset.value === 'number' ? preset.value : scales.value[preset.value],
)
const fitted = computed(() => preset.value === 'auto' || preset.value === 'fit')
const minimumScale = computed(() => Math.min(0.05, scales.value.fit))
const percent = (value: number) =>
  n(value, { style: 'percent', maximumFractionDigits: value < 0.1 ? 1 : 0 })
const percentage = computed(() => percent(scale.value))
const nextPreset = computed(() => {
  // A dialog sized to the image can differ by a fraction of a pixel after layout.
  const at = (value: number) => percentage.value === percent(value)
  if (at(scales.value.fit)) {
    if (!at(scales.value.cover)) return 'cover'
    if (!at(1)) return 'actual'
    return
  }
  return at(scales.value.cover) && !at(1) ? 'actual' : 'fit'
})
const presetIcons = {
  fit: 'i-lucide-fullscreen',
  cover: 'i-lucide-expand',
  actual: 'i-lucide-square-equal',
}
const nextLabel = computed(() => t(`panels.image.${nextPreset.value ?? 'fit'}`))
const canPan = computed(
  () =>
    ready.value &&
    (natural.value.width * scale.value > bounds.value.width + 1 ||
      natural.value.height * scale.value > bounds.value.height + 1),
)
const imageStyle = computed(() => ({
  width: `${natural.value.width * scale.value}px`,
  height: `${natural.value.height * scale.value}px`,
  transform: `translate(${pan.value.x}px, ${pan.value.y}px) translate(-50%, -50%)`,
  visibility: ready.value ? ('visible' as const) : ('hidden' as const),
}))
type Point = { x: number; y: number }
const pointers = new Map<number, Point>()
let gesture:
  { center: Point; distance: number; scale: number; pan: Point; count: number } | undefined
let observer: ResizeObserver | undefined
let disposed = false
let suppressDoubleClickUntil = 0
let lastTouchTap: { at: number; point: Point } | undefined
let hiding: ReturnType<typeof setTimeout> | undefined
/** A short rest before the bar goes, as a player waits before hiding its controls. */
const HIDE_AFTER = 1500
function showControls() {
  clearTimeout(hiding)
  controlsShown.value = true
}
function hideControlsSoon() {
  if (touch.value) return
  clearTimeout(hiding)
  hiding = setTimeout(() => (controlsShown.value = false), HIDE_AFTER)
}
let touchStart: { id: number; at: number; point: Point; moved: boolean } | undefined

function clampPan(value: Point, zoom = scale.value): Point {
  const maxX = Math.max(0, (natural.value.width * zoom - bounds.value.width) / 2)
  const maxY = Math.max(0, (natural.value.height * zoom - bounds.value.height) / 2)
  return {
    x: Math.min(maxX, Math.max(-maxX, value.x)),
    y: Math.min(maxY, Math.max(-maxY, value.y)),
  }
}
function localPoint(clientX: number, clientY: number): Point {
  const element = viewport.value!,
    box = element.getBoundingClientRect()
  return {
    x: ((clientX - box.left) * element.clientWidth) / box.width - element.clientWidth / 2,
    y: ((clientY - box.top) * element.clientHeight) / box.height - element.clientHeight / 2,
  }
}
function position() {
  const points = [...pointers.values()]
  const a = points[0]!,
    b = points[1]
  return {
    center: b ? { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } : a,
    distance: b ? Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)) : 1,
    count: points.length,
  }
}
function rebase() {
  gesture = pointers.size ? { ...position(), scale: scale.value, pan: { ...pan.value } } : undefined
  dragging.value = !!gesture && (canPan.value || pointers.size > 1)
}
function clearPointers() {
  const ids = [...pointers.keys()]
  pointers.clear()
  gesture = undefined
  touchStart = undefined
  lastTouchTap = undefined
  dragging.value = false
  for (const id of ids)
    if (viewport.value?.hasPointerCapture(id)) viewport.value.releasePointerCapture(id)
}
function fit(mode: Preset = 'auto') {
  clearPointers()
  preset.value = mode
  pan.value = { x: 0, y: 0 }
}
function resize() {
  const element = viewport.value
  if (disposed || !element?.clientWidth || !element.clientHeight) return
  if (element.clientWidth !== bounds.value.width || element.clientHeight !== bounds.value.height) {
    clearPointers()
  }
  bounds.value = { width: element.clientWidth, height: element.clientHeight }
  pan.value = clampPan(pan.value)
  rebase()
}
function loaded(event: Event) {
  const image = event.currentTarget as HTMLImageElement
  if (
    disposed ||
    image.dataset.previewId !== props.id ||
    !image.naturalWidth ||
    !image.naturalHeight
  )
    return
  natural.value = { width: image.naturalWidth, height: image.naturalHeight }
  resize()
  fit()
  emit('loaded', props.id, image.naturalWidth, image.naturalHeight)
}
function failed(event: Event) {
  if (!disposed && (event.currentTarget as HTMLImageElement).dataset.previewId === props.id)
    emit('failed', props.id)
}
function zoom(value: number, anchor: Point = { x: 0, y: 0 }) {
  if (!ready.value || !Number.isFinite(value)) return
  const next = Math.min(maximumScale, Math.max(minimumScale.value, value))
  const ratio = next / scale.value
  pan.value = clampPan(
    {
      x: anchor.x - (anchor.x - pan.value.x) * ratio,
      y: anchor.y - (anchor.y - pan.value.y) * ratio,
    },
    next,
  )
  preset.value = next
  rebase()
}
function wheel(event: WheelEvent) {
  if (props.readOnly) return
  event.preventDefault()
  event.stopPropagation()
  const delta =
    event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? bounds.value.height : 1)
  if (!delta) return
  zoom(
    scale.value * Math.exp(Math.max(-1, Math.min(1, -delta * 0.002))),
    localPoint(event.clientX, event.clientY),
  )
}
function pointerDown(event: PointerEvent) {
  if (props.readOnly || !ready.value || event.button !== 0) return
  event.preventDefault()
  event.stopPropagation()
  const point = localPoint(event.clientX, event.clientY)
  pointers.set(event.pointerId, point)
  viewport.value?.setPointerCapture(event.pointerId)
  if (event.pointerType === 'touch' && pointers.size === 1)
    touchStart = { id: event.pointerId, at: performance.now(), point, moved: false }
  else {
    touchStart = undefined
    lastTouchTap = undefined
  }
  rebase()
}
function pointerMove(event: PointerEvent) {
  if (!pointers.has(event.pointerId) || !gesture) return
  event.preventDefault()
  event.stopPropagation()
  const point = localPoint(event.clientX, event.clientY)
  pointers.set(event.pointerId, point)
  if (touchStart && Math.hypot(point.x - touchStart.point.x, point.y - touchStart.point.y) > 6) {
    touchStart.moved = true
    lastTouchTap = undefined
  }
  const current = position()
  const distance = Math.hypot(
    current.center.x - gesture.center.x,
    current.center.y - gesture.center.y,
  )
  if (distance > 3 || current.count > 1) suppressDoubleClickUntil = performance.now() + 350
  if (current.count > 1) {
    const next = Math.max(
      minimumScale.value,
      Math.min(maximumScale, (gesture.scale * current.distance) / gesture.distance),
    )
    const ratio = next / gesture.scale
    preset.value = next
    pan.value = clampPan(
      {
        x: current.center.x - (gesture.center.x - gesture.pan.x) * ratio,
        y: current.center.y - (gesture.center.y - gesture.pan.y) * ratio,
      },
      next,
    )
  } else if (canPan.value) {
    pan.value = clampPan({
      x: gesture.pan.x + current.center.x - gesture.center.x,
      y: gesture.pan.y + current.center.y - gesture.center.y,
    })
  }
}
function toggleZoom(point: Point) {
  if (!fitted.value) fit()
  else zoom(Math.max(1, scale.value * 2), point)
}
function pointerEnd(event: PointerEvent, cancelled = false) {
  if (!pointers.has(event.pointerId)) return
  event.preventDefault()
  event.stopPropagation()
  const tap = touchStart?.id === event.pointerId ? touchStart : undefined
  pointers.delete(event.pointerId)
  if (viewport.value?.hasPointerCapture(event.pointerId))
    viewport.value.releasePointerCapture(event.pointerId)
  touchStart = undefined
  rebase()
  if (cancelled) {
    lastTouchTap = undefined
    return
  }
  if (tap && !tap.moved && performance.now() - tap.at < 300) {
    const now = performance.now()
    if (
      lastTouchTap &&
      now - lastTouchTap.at < 320 &&
      Math.hypot(tap.point.x - lastTouchTap.point.x, tap.point.y - lastTouchTap.point.y) < 24
    ) {
      toggleZoom(tap.point)
      lastTouchTap = undefined
      suppressDoubleClickUntil = now + 500
    } else lastTouchTap = { at: now, point: tap.point }
  }
}
function doubleClick(event: MouseEvent) {
  if (props.readOnly) return
  event.preventDefault()
  event.stopPropagation()
  if (performance.now() >= suppressDoubleClickUntil)
    toggleZoom(localPoint(event.clientX, event.clientY))
}
function hidden() {
  if (document.hidden) clearPointers()
}
onMounted(() => {
  observer = new ResizeObserver(resize)
  if (viewport.value) observer.observe(viewport.value)
  resize()
  window.addEventListener('blur', clearPointers)
  document.addEventListener('visibilitychange', hidden)
})
onBeforeUnmount(() => {
  disposed = true
  clearTimeout(hiding)
  clearPointers()
  observer?.disconnect()
  window.removeEventListener('blur', clearPointers)
  document.removeEventListener('visibilitychange', hidden)
})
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
      @wheel="wheel"
      @pointerdown="pointerDown"
      @pointermove="pointerMove"
      @pointerup="pointerEnd"
      @pointercancel="pointerEnd($event, true)"
      @lostpointercapture="pointerEnd($event, true)"
      @dblclick="doubleClick"
      @pointerenter="showControls"
      @pointerleave="hideControlsSoon"
      @dragstart.prevent
      @contextmenu.stop
    >
      <img
        class="download-preview-image"
        :data-preview-id="id"
        :src="src"
        :alt="alt"
        :style="imageStyle"
        draggable="false"
        @load="loaded"
        @error="failed"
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
            class: touch ? 'min-w-[44px] min-h-[44px] justify-center' : undefined,
          },
        }"
      >
        <UButton
          icon="i-lucide-minus"
          :aria-label="t('panels.image.zoomOut')"
          :title="t('panels.image.zoomOut')"
          :disabled="scale <= minimumScale + 0.00001"
          @click="zoom(scale / 1.25)"
        />
        <UButton
          :icon="presetIcons[nextPreset ?? 'fit']"
          :aria-label="nextLabel"
          :aria-description="`${t('panels.image.scale')} ${percentage}`"
          :title="nextLabel"
          :disabled="!nextPreset"
          @click="fit(nextPreset)"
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
          @click="zoom(scale * 1.25)"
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
  bottom: 8px;
  z-index: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 2px;
  padding: 2px;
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
  translate: -50% 4px;
  pointer-events: none;
}
@media (prefers-reduced-motion: reduce) {
  .image-preview-tools {
    transition: none;
  }
}
</style>
