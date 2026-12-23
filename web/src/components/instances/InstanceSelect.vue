<script setup lang="ts">
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import UDropdownMenu from '@nuxt/ui/components/DropdownMenu.vue'
import { instanceMenuClass, useInstanceMenu } from '../../composables/instances/instance-menu'
import { activeInstance } from '../../composables/instances/instances'
import { useSessionStore } from '../../stores/session'
import InstanceMenuLabel from './InstanceMenuLabel.vue'

// Which instance to sign in to.
const { t } = useI18n()
const session = useSessionStore()
const { items, switching } = useInstanceMenu()
const open = ref(false)
</script>

<template>
  <UDropdownMenu
    v-model:open="open"
    :modal="false"
    :items="items"
    :content="{ side: 'top', align: 'start', sideOffset: 6 }"
    :ui="{ content: instanceMenuClass }"
  >
    <template #item-label="{ item }">
      <InstanceMenuLabel :label="item.label" :server="item.server" />
    </template>
    <UButton
      color="neutral"
      variant="outline"
      size="lg"
      block
      :active="open"
      icon="i-lucide-server"
      trailing-icon="i-lucide-chevron-down"
      class="instance-trigger mb-3 justify-start"
      :disabled="switching || session.signingIn"
      :aria-busy="switching"
      :title="activeInstance.base"
      :aria-label="`${t('instances.instance')}: ${activeInstance.name}`"
    >
      <span class="min-w-0 flex-1 truncate text-left">{{ activeInstance.name }}</span>
      <span
        v-if="session.serverBuild"
        class="max-w-[50%] flex-none truncate text-xs font-normal text-muted tabular-nums"
        :title="`${t('instances.serverVersion')}: ${session.serverBuild.build.version}${session.serverBuild.fresh ? '' : ` · ${t('instances.lastSeen')}`}`"
      >
        {{ session.serverBuild.build.version }}
      </span>
    </UButton>
  </UDropdownMenu>
</template>
