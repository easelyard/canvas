<script setup lang="ts">
import { computed, useId } from 'vue'
import {
  CANVAS_GLYPH_PATH,
  CANVAS_ICON_SPAN,
  CANVAS_ICON_STROKES,
  CANVAS_WORDMARK_LETTERS,
  CANVAS_WORDMARK_SCHEDULE,
  CANVAS_WORDMARK_VIEWBOX,
  spanProgress,
} from '../../utils/brand-wordmark'

const props = defineProps<{
  size: number
  /** Normalized reveal progress in [0, 1]. */
  progress: number
}>()

const uid = useId()
const iconMaskId = `canvas-icon-mask-${uid}`
const glyphShapeId = `canvas-glyph-${uid}`
const ratio = computed(() => Math.max(0, Math.min(1, props.progress)))

function iconStrokeStyle(startU: number, len: number) {
  const p = spanProgress(ratio.value, startU / CANVAS_ICON_SPAN, (startU + len) / CANVAS_ICON_SPAN)
  return {
    strokeDasharray: `${len} ${len + 2}`,
    strokeDashoffset: `${(len * (1 - p)).toFixed(3)}`,
    opacity: p > 0.0005 ? '1' : '0',
  }
}

function wordStrokeStyle(id: string) {
  const item = CANVAS_WORDMARK_SCHEDULE[id]
  if (!item) return { strokeDasharray: '100 104', strokeDashoffset: '100', opacity: '0' }
  const p = spanProgress(ratio.value, item.start, item.end)
  return {
    strokeDasharray: `${item.length.toFixed(2)} ${(item.length + 4).toFixed(2)}`,
    strokeDashoffset: `${(item.length * (1 - p)).toFixed(3)}`,
    opacity: p > 0.0005 ? '1' : '0',
  }
}
</script>

<template>
  <div class="brand">
    <span class="brand-symbol">
      <svg :width="size" :height="size" viewBox="0 0 24 24" aria-hidden="true">
        <defs>
          <path :id="glyphShapeId" :d="CANVAS_GLYPH_PATH" fill-rule="evenodd" />
          <mask :id="iconMaskId" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24">
            <rect x="0" y="0" width="24" height="24" fill="black" />
            <path
              v-for="stroke in CANVAS_ICON_STROKES"
              :key="stroke.id"
              :d="stroke.d"
              fill="none"
              stroke="white"
              stroke-width="2.2"
              stroke-linecap="butt"
              stroke-linejoin="miter"
              :style="iconStrokeStyle(stroke.startU, stroke.len)"
            />
          </mask>
        </defs>
        <use :href="`#${glyphShapeId}`" class="brand-icon-ghost" />
        <use :href="`#${glyphShapeId}`" fill="currentColor" :mask="`url(#${iconMaskId})`" />
      </svg>
    </span>
    <span class="brand-name">
      <span class="sr-only">canvas</span>
      <svg
        class="brand-wordmark"
        :viewBox="CANVAS_WORDMARK_VIEWBOX"
        fill="currentColor"
        aria-hidden="true"
      >
        <defs>
          <mask
            v-for="letter in CANVAS_WORDMARK_LETTERS"
            :id="`canvas-w-${letter.id}-${uid}`"
            :key="letter.id"
            maskUnits="userSpaceOnUse"
            x="0"
            y="7"
            width="92"
            height="19"
          >
            <rect x="0" y="7" width="92" height="19" fill="black" />
            <path
              v-for="stroke in letter.strokes"
              :key="stroke.id"
              :d="stroke.d"
              fill="none"
              stroke="white"
              :stroke-width="stroke.width"
              stroke-linecap="butt"
              stroke-linejoin="round"
              :style="wordStrokeStyle(stroke.id)"
            />
          </mask>
        </defs>
        <path
          v-for="letter in CANVAS_WORDMARK_LETTERS"
          :key="`g-${letter.id}`"
          :d="letter.glyph"
          class="brand-wordmark-ghost"
        />
        <path
          v-for="letter in CANVAS_WORDMARK_LETTERS"
          :key="`a-${letter.id}`"
          :d="letter.glyph"
          :mask="`url(#canvas-w-${letter.id}-${uid})`"
        />
        <g v-if="ratio >= 0.995">
          <path
            v-for="letter in CANVAS_WORDMARK_LETTERS"
            :key="`s-${letter.id}`"
            :d="letter.glyph"
          />
        </g>
      </svg>
    </span>
  </div>
</template>

<style scoped>
.brand {
  user-select: none;
  display: flex;
  align-items: center;
  gap: 0.75rem;
  font-size: var(--text-3xl);
  font-weight: 600;
  letter-spacing: -0.05em;
  color: var(--ui-text-highlighted);
}
.brand-symbol {
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--ui-primary);
}
.brand-icon-ghost {
  fill: color-mix(in srgb, currentColor 20%, transparent);
}
.brand-name {
  display: inline-flex;
  align-items: center;
}
.brand-wordmark {
  display: block;
  height: 0.54em;
  width: auto;
  overflow: visible;
}
.brand-wordmark-ghost {
  fill: color-mix(in srgb, currentColor 18%, transparent);
}
</style>
