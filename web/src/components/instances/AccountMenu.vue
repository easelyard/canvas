<script setup lang="ts">
import { computed, useTemplateRef } from 'vue'
import { storeToRefs } from 'pinia'
import { useI18n } from 'vue-i18n'
import UAvatar from '@nuxt/ui/components/Avatar.vue'
import UButton from '@nuxt/ui/components/Button.vue'
import UDropdownMenu, { type DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue'
import { apiContext, isCurrentApi } from '../../api/api'
import { device } from '../../composables/devices/device'
import { ask } from '../../composables/dialogs'
import { instanceMenuClass, useInstanceMenu } from '../../composables/instances/instance-menu'
import { activeInstance } from '../../composables/instances/instances'
import { notify, noticeDuration, toastAction } from '../../composables/notify'
import { onlyOnCanvas, usePointerDismiss } from '../../composables/pointer-dismiss'
import { useSessionStore } from '../../stores/session'
import { useShellStore } from '../../stores/shell'
import AccountDialog from '../account/AccountDialog.vue'
import DeviceSettings from '../devices/DeviceSettings.vue'
import InstanceMenuLabel from './InstanceMenuLabel.vue'

// Who works here: this device, the account and the instance it is signed in to.
const { t } = useI18n()
const session = useSessionStore()
const { accountMenuOpen: open } = storeToRefs(useShellStore())
const { items: instanceItems, switching } = useInstanceMenu()
const dismiss = usePointerDismiss(open, useTemplateRef('trigger'), onlyOnCanvas)
async function openAccount(initialTab?: 'integrations') {
  if ((await ask(AccountDialog, { initialTab })) !== 'review-tokens') return
  const context = apiContext()
  notify.success(t('account.passwordChanged'), {
    description: t('account.token.stillValid'),
    duration: noticeDuration.warning,
    actions: [
      {
        ...toastAction,
        label: t('account.token.review'),
        // Another sign-in may have taken over while the notice stood.
        onClick: () => void (isCurrentApi(context) && openAccount('integrations')),
      },
    ],
  })
}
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
      onSelect: () => void openAccount(),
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

<style scoped>
.sidebar-account {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  align-items: center;
  gap: 0.5rem;
  min-width: 0;
  /* The avatar starts where the navigation icons do. */
  padding: 0.25rem calc((var(--sidebar-rail) - var(--sidebar-icon)) / 2);
  border-radius: calc(var(--ui-radius) * 1.5);
  font-size: var(--text-xs);
  text-align: left;
}
.sidebar-open .sidebar-account {
  min-height: 2.5rem;
  font-size: var(--text-sm);
}
.sidebar-account:hover,
.sidebar-account[aria-expanded='true'] {
  background: color-mix(in oklab, var(--ui-bg-inverted) 10%, transparent);
}
.sidebar-avatar {
  width: calc(var(--sidebar-rail) - 0.25rem);
  height: calc(var(--sidebar-rail) - 0.25rem);
}
.sidebar-account > span:nth-child(2),
.sidebar-account small {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sidebar-account small {
  display: block;
  margin-top: 0.125rem;
  font-size: var(--text-xs);
  line-height: 1.2;
  color: var(--ui-text-dimmed);
}
</style>
