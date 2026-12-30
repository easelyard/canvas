<script setup lang="ts">
import CanvasGlyph from './CanvasGlyph.vue'
import { CANVAS_WORDMARK_LETTERS, CANVAS_WORDMARK_VIEWBOX } from '../utils/brand-wordmark'

defineProps<{ size: number }>()
</script>

<template>
  <div class="brand">
    <span class="brand-symbol">
      <CanvasGlyph name="canvas" :size="size" />
    </span>
    <span class="brand-name">
      <span class="sr-only">canvas</span>
      <svg
        class="brand-wordmark"
        :viewBox="CANVAS_WORDMARK_VIEWBOX"
        fill="currentColor"
        aria-hidden="true"
      >
        <path v-for="letter in CANVAS_WORDMARK_LETTERS" :key="letter.id" :d="letter.glyph" />
      </svg>
    </span>
    <slot />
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
</style>
