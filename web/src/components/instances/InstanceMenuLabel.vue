<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { buildLabel } from '../../../../shared/build-info'
import type { ObservedBuild } from '../../composables/instances/instance-builds'
import { buildTitle } from '../../utils/build-info'

// A menu item's name, with the version its server last answered when it is an instance.
defineProps<{ label?: string; server?: ObservedBuild }>()
const { t } = useI18n()
</script>

<template>
  <span class="flex min-w-0 items-center gap-2.5">
    <span class="truncate">{{ label }}</span>
    <span
      v-if="server"
      class="max-w-[60%] flex-none truncate text-xs font-normal"
      :class="server.fresh ? 'text-muted' : 'text-dimmed'"
      :title="buildTitle(server.build) + (server.fresh ? '' : ` · ${t('instances.lastSeen')}`)"
    >
      {{ buildLabel(server.build) }}
      <span v-if="!server.fresh">· {{ t('instances.lastSeen') }}</span>
    </span>
  </span>
</template>
