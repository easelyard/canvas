<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { KeyPresses } from '../../composables/terminal/key-presses'
import { deckRows } from '../../utils/terminal/key-deck'

// The built-in keyboard's keys.
defineProps<{ presses: KeyPresses; disabled: boolean }>()
const { t } = useI18n()
const rows = computed(deckRows)
</script>

<template>
  <div
    class="mobile-key-deck"
    role="group"
    :aria-label="t('terminal.keyboard.full')"
    @scroll.capture="presses.cancel()"
    @contextmenu.prevent
  >
    <div
      v-for="row in rows"
      :key="row.keys[0]?.key"
      class="mobile-key-deck-row"
      :class="row.class"
      role="group"
      :aria-label="row.name"
    >
      <button
        v-for="key in row.keys"
        :key="key.key"
        type="button"
        :disabled="disabled"
        :aria-label="key.label"
        :title="key.label"
        :aria-pressed="presses.pressed(key.key)"
        :style="key.span ? { gridColumn: `span ${key.span}` } : undefined"
        :class="{
          'letter-key': key.key.length === 1,
          'edge-key': ['Shift', 'ShiftRight', 'Backspace', 'Enter'].includes(key.key),
          'symbol-key': ['Meta', 'Home', 'End'].includes(key.key),
        }"
        v-on="presses.on(key.key)"
      >
        {{ presses.face(key) }}
      </button>
    </div>
  </div>
</template>

<style scoped>
/* The deck has the height of its rows and scrolls where a short frame leaves it less. A row
   grows with the deck width, as the key labels do, up to a full touch target. */
.mobile-key-deck {
  container-type: inline-size;
  flex: 0 1 auto;
  display: flex;
  flex-direction: column;
  gap: var(--key-gap);
  max-height: max(5.5rem, calc(var(--mobile-height, var(--ui-viewport-height)) - 18.75rem));
  overflow-x: hidden;
  overflow-y: auto;
  overscroll-behavior: contain;
  touch-action: pan-y;
  scrollbar-width: thin;
  scrollbar-color: var(--control-edge) transparent;
}
.mobile-key-deck-row {
  flex: none;
  display: grid;
  gap: var(--key-gap);
  min-width: 0;
  height: clamp(2.25rem, 10.5cqw, 3rem);
}
.mobile-key-deck button {
  min-width: 0;
  min-height: 0;
  padding: 0 0.125rem;
  touch-action: pan-y;
  font-size: clamp(0.625rem, 3cqw, 0.75rem);
}
.mobile-key-deck .letter-key {
  font-size: clamp(0.875rem, 4.3cqw, 1.125rem);
}
.mobile-key-standard {
  grid-template-columns: repeat(14, minmax(0, 1fr));
}
.mobile-key-functions {
  grid-template-columns: repeat(12, minmax(0, 1fr));
}
.mobile-key-bottom button {
  padding: 0;
  font-size: clamp(0.5rem, 2.4cqw, 0.75rem);
  letter-spacing: -0.02em;
}
.mobile-key-bottom .symbol-key {
  font-size: clamp(0.75rem, 3.6cqw, 1.125rem);
  font-family: system-ui, sans-serif;
  letter-spacing: 0;
}
.mobile-key-deck .edge-key {
  font-size: clamp(0.875rem, 4cqw, 1.25rem);
}
.mobile-key-deck .edge-key:not([aria-pressed='true']) {
  background: var(--ui-bg-elevated);
}
</style>
