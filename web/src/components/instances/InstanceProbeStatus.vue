<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import { buildLabel, type BuildInfo } from '../../../../shared/build-info'
import { buildTitle } from '../../utils/build-info'

// What the server at an address answers: its version, or why there is none yet.
defineProps<{ pending: boolean; failed: boolean; build?: BuildInfo }>()
const emit = defineEmits<{ retry: [] }>()
const { t } = useI18n()
</script>

<template>
  <span class="instance-probe-status min-w-0 flex-1 truncate text-xs text-muted" role="status">
    <template v-if="pending">{{ t('instances.probing') }}</template>
    <UButton
      v-else-if="failed"
      color="neutral"
      variant="link"
      size="xs"
      class="p-0"
      @click="emit('retry')"
    >
      {{ t('instances.probeFailed') }} · {{ t('instances.retry') }}
    </UButton>
    <span v-else-if="build" :title="buildTitle(build)">{{ buildLabel(build) }}</span>
  </span>
</template>
