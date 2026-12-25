<script setup lang="ts">
import { computed } from 'vue'
import type { TerminalSnapshot } from '../../api/types'
import { windowTerminalTitle } from '../../utils/workspace/window-title'

const { window, paneId, description } = defineProps<{
  window: Pick<TerminalSnapshot, 'name' | 'panes'>
  paneId?: string
  description?: string
}>()
const terminalTitle = computed(() => windowTerminalTitle(window, paneId))
const title = computed(() =>
  [window.name, terminalTitle.value, description].filter(Boolean).join('\n'),
)
</script>

<template>
  <span class="window-title" :title="title">
    <span class="terminal-tab-name">{{ window.name }}</span>
    <span v-if="terminalTitle" class="terminal-live-title">{{ terminalTitle }}</span>
  </span>
</template>

<style scoped>
.window-title {
  display: grid;
  grid-auto-flow: column;
  justify-content: start;
  align-items: center;
  gap: 0.5rem;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
}
.terminal-tab-name,
.terminal-live-title {
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
}
.terminal-live-title {
  color: var(--window-title-color, var(--ui-text-muted));
  font-weight: 400;
}
</style>
