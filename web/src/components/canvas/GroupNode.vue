<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import UIcon from '@nuxt/ui/components/Icon.vue'
import type { NodeProps } from '@vue-flow/core'

const { t, n } = useI18n()
defineProps<
  NodeProps<{
    name: string
    subtitle?: string
    kind: 'runtime' | 'space'
    count?: number
    width?: number
    height?: number
  }>
>()
</script>
<template>
  <div
    v-if="data.kind === 'runtime'"
    class="runtime-group"
    :style="{ width: `${data.width}px`, height: `${data.height}px` }"
  >
    <header>
      <UIcon name="i-lucide-cpu" class="size-[16px] text-dimmed" />
      <strong>{{ data.name }}</strong>
      <span v-if="data.subtitle" class="runtime-type">{{ data.subtitle }}</span>
      <span class="runtime-count">
        {{ t('panels.windows', { count: n(data.count ?? 0) }, data.count ?? 0) }}
      </span>
    </header>
  </div>
  <div v-else class="space-label">
    <UIcon name="i-lucide-layers" class="size-[15px]" />
    <strong>{{ data.name }}</strong>
    <i />
    <span>{{ t('panels.windows', { count: n(data.count ?? 0) }, data.count ?? 0) }}</span>
  </div>
</template>
