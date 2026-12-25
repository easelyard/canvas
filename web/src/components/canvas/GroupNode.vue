<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import UIcon from '@nuxt/ui/components/Icon.vue'

const { t, n } = useI18n()
defineProps<{
  data: {
    name: string
    subtitle?: string
    kind: 'runtime' | 'space'
    count?: number
    width?: number
    height?: number
  }
}>()
</script>
<template>
  <div
    v-if="data.kind === 'runtime'"
    class="runtime-group"
    :style="{ width: `${data.width}px`, height: `${data.height}px` }"
  >
    <header>
      <span class="runtime-symbol"><UIcon name="i-lucide-server" class="size-4" /></span>
      <strong class="min-w-0 truncate">{{ data.name }}</strong>
      <span class="runtime-count shrink-0">
        {{ t('app.windowCount', { count: n(data.count ?? 0) }, data.count ?? 0) }}
      </span>
      <span class="runtime-type">{{ data.subtitle }}</span>
    </header>
  </div>
  <div v-else class="space-label">
    <UIcon name="i-lucide-layers" class="size-4" />
    <strong class="min-w-0 truncate">{{ data.name }}</strong>
    <i />
    <span>{{ t('app.windowCount', { count: n(data.count ?? 0) }, data.count ?? 0) }}</span>
  </div>
</template>

<style scoped>
.runtime-group {
  border: 1px solid var(--scene-line);
  border-radius: calc(var(--ui-radius) * 4);
  background: var(--scene-panel);
  overflow: hidden;
}
.runtime-group > header {
  height: 3.25rem;
  display: flex;
  align-items: center;
  gap: 0.75rem;
  padding: 0 1.5rem;
  border-bottom: 1px solid var(--scene-line);
}
.runtime-group strong {
  font-size: var(--text-sm);
  font-weight: 500;
  color: var(--ui-text-toned);
}
.runtime-symbol {
  display: flex;
  color: var(--ui-text-muted);
}
.runtime-count {
  margin-left: 0.25rem;
  font-size: var(--text-xs);
  color: var(--ui-text-dimmed);
}
.runtime-type {
  margin-left: auto;
  padding: 0.25rem;
  border: 1px solid var(--scene-line);
  border-radius: var(--ui-radius);
  font-family: monospace;
  font-size: var(--text-xs);
  letter-spacing: 0.08em;
  color: var(--ui-text-dimmed);
}
.space-label {
  height: 1.5rem;
  display: flex;
  align-items: center;
  gap: 0.5rem;
  font-size: var(--text-xs);
  color: var(--ui-text-dimmed);
}
.space-label strong {
  font-weight: 500;
  color: var(--ui-text-toned);
}
.space-label i {
  flex: 1;
  border-top: 1px solid var(--scene-line);
  margin: 0 0.25rem;
}
</style>
