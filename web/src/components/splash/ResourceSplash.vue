<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import UAlert from '@nuxt/ui/components/Alert.vue'
import UButton from '@nuxt/ui/components/Button.vue'
import UIcon from '@nuxt/ui/components/Icon.vue'
import ProgressTrack from '../ProgressTrack.vue'
import { appResources } from '../../composables/app-resources'
import type { SplashStage } from './use-splash-progress'

const props = defineProps<{
  stage: SplashStage
  ratio: number
  reducedMotion: boolean
}>()

const { t } = useI18n()

const sizeLabel = computed(() => {
  const mib = 1024 * 1024
  const displayedBytes =
    props.stage === 'done' || props.reducedMotion
      ? appResources.loadedBytes.value
      : props.ratio * appResources.totalBytes.value
  return `${(displayedBytes / mib).toFixed(1)} / ${(appResources.totalBytes.value / mib).toFixed(1)} MiB`
})
</script>

<template>
  <div class="resource-splash" role="status">
    <template v-if="appResources.error.value">
      <UAlert color="error" variant="subtle" :title="appResources.error.value" role="alert">
        <template #actions>
          <UButton
            color="error"
            variant="soft"
            size="xs"
            :label="t('common.retry')"
            @click="appResources.retry"
          />
        </template>
      </UAlert>
    </template>
    <template v-else>
      <div class="resource-splash-row">
        <div class="resource-status-slot" :class="{ 'is-ready': stage === 'ready' }">
          <span class="resource-status-loading tabular-nums">
            {{
              t('common.loadingResources', {
                loaded: appResources.loadedCount.value,
                total: appResources.totalCount.value,
              })
            }}
          </span>
          <span class="resource-status-ready" aria-hidden="true">
            <UIcon name="i-lucide-check" class="size-3.5 text-primary" />
            <span>{{ t('common.ready') }}</span>
          </span>
        </div>
        <span
          class="resource-size-label tabular-nums text-dimmed"
          :class="{ 'is-ready': stage === 'ready' }"
        >
          {{ sizeLabel }}
        </span>
      </div>
      <ProgressTrack :value="ratio" :label="t('common.progress')" :paused="stage !== 'loading'" />
    </template>
  </div>
</template>

<style scoped>
.resource-splash {
  display: grid;
  gap: 0.625rem;
}
.resource-splash-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  min-height: 1.25rem;
  font-size: var(--text-sm);
  color: var(--ui-text-muted);
}
.resource-status-slot {
  position: relative;
  display: inline-flex;
  align-items: center;
  height: 1.25rem;
}
.resource-status-loading,
.resource-status-ready {
  display: inline-flex;
  align-items: center;
  gap: 0.375rem;
  white-space: nowrap;
  transition:
    opacity 200ms ease,
    transform 200ms ease;
}
.resource-status-ready {
  position: absolute;
  inset: 0 auto auto 0;
  opacity: 0;
  transform: translateY(3px);
  color: var(--ui-text-highlighted);
}
.resource-status-slot.is-ready .resource-status-loading {
  opacity: 0;
  transform: translateY(-3px);
}
.resource-status-slot.is-ready .resource-status-ready {
  opacity: 1;
  transform: translateY(0);
}
.resource-size-label {
  transition: opacity 200ms ease;
}
.resource-size-label.is-ready {
  opacity: 0.45;
}
</style>
