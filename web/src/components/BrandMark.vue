<script setup lang="ts">
import CanvasGlyph from './CanvasGlyph.vue'

defineProps<{ size: number }>()
</script>

<template>
  <div class="brand">
    <span class="brand-symbol"><CanvasGlyph name="canvas" :size="size" /></span>
    <span class="brand-name">canvas</span>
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
  text-box: trim-both ex alphabetic;
}
</style>
