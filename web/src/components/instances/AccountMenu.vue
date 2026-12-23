<script setup lang="ts">
import { computed, useTemplateRef } from 'vue'
import { storeToRefs } from 'pinia'
import { useI18n } from 'vue-i18n'
import UAvatar from '@nuxt/ui/components/Avatar.vue'
import UButton from '@nuxt/ui/components/Button.vue'
import UDropdownMenu, { type DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue'
import { device } from '../../composables/devices/device'
import { ask } from '../../composables/dialogs'
import { instanceMenuClass, useInstanceMenu } from '../../composables/instances/instance-menu'
import { activeInstance } from '../../composables/instances/instances'
import { notify } from '../../composables/notify'
import { usePointerDismiss } from '../../composables/pointer-dismiss'
import { useSessionStore } from '../../stores/session'
import { useShellStore } from '../../stores/shell'
import DeviceSettings from '../devices/DeviceSettings.vue'
import AccountDialog from './AccountDialog.vue'
import InstanceMenuLabel from './InstanceMenuLabel.vue'

// Who works here: this device, the account and the instance it is signed in to.
const { t } = useI18n()
const session = useSessionStore()
const { accountMenuOpen: open } = storeToRefs(useShellStore())
const { items: instanceItems, switching } = useInstanceMenu()
const dismiss = usePointerDismiss(open, useTemplateRef('trigger'), {
  // Reka owns the whole menu tree, including portalled submenus. Only canvas
  // gestures need capture dismissal because they can stop native bubbling.
  outside: (event) =>
    event.target instanceof Element && !!event.target.closest('.graph-wrap, .focus-overlay'),
})
const items = computed<DropdownMenuItem[][]>(() => [
  [
    {
      label: t('settings.deviceSettings'),
      icon: 'i-lucide-monitor-smartphone',
      onSelect: () => void ask(DeviceSettings),
    },
    {
      label: t('account.settings'),
      icon: 'i-lucide-user-round',
      onSelect: () => void ask(AccountDialog),
    },
    {
      label: activeInstance.value.name,
      icon: 'i-lucide-server',
      children: instanceItems.value,
      content: { collisionPadding: 12 },
      ui: { content: instanceMenuClass },
    },
  ],
  [
    {
      label: t('account.signOutInstance'),
      icon: 'i-lucide-log-out',
      color: 'error',
      onSelect: () => void session.logout().catch(notify.error),
    },
  ],
])
</script>

<template>
  <UDropdownMenu
    v-model:open="open"
    :modal="false"
    :items="items"
    :content="{ side: 'top', align: 'start', sideOffset: 6, ...dismiss }"
    :ui="{ content: `${instanceMenuClass} account-menu` }"
  >
    <template #item-label="{ item }">
      <InstanceMenuLabel :label="item.label" :server="item.server" />
    </template>
    <UButton
      ref="trigger"
      color="neutral"
      variant="ghost"
      class="sidebar-account"
      :active="open"
      :disabled="switching"
      :aria-busy="switching"
      :title="`${device.name} · ${session.username} · ${activeInstance.name}`"
      :aria-label="`${device.name} · ${t('account.title')}: ${session.username} · ${activeInstance.name}`"
    >
      <UAvatar :src="device.avatar" :alt="device.name" class="sidebar-avatar" />
      <span>
        {{ device.name }}
        <small>{{ session.username }} · {{ activeInstance.name }}</small>
      </span>
    </UButton>
  </UDropdownMenu>
</template>
