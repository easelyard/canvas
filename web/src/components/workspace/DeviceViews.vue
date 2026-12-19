<script setup lang="ts">
import DeviceAvatar from './DeviceAvatar.vue'
import UButton from '@nuxt/ui/components/Button.vue'
import UDropdownMenu from '@nuxt/ui/components/DropdownMenu.vue'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useCanvasScene } from '../../composables/canvas/scene/scene'
const scene = useCanvasScene()
const { t } = useI18n()
const { peers, preview } = scene.presence
const limit = computed(() => (scene.shell.sidebarDrawer ? 1 : 3))
</script>
<template>
  <div
    v-if="peers.length"
    class="flex shrink-0 items-center gap-1"
    :inert="scene.workspace.pending || scene.layout.editing.value || undefined"
  >
    <UButton
      v-for="peer in peers.slice(0, limit)"
      :key="peer.id"
      variant="ghost"
      color="neutral"
      class="group rounded-full p-0"
      :class="{ 'size-[40px]': scene.shell.mobile }"
      :data-peer="peer.id"
      :aria-expanded="scene.shell.mobile ? preview === peer.id : undefined"
      :title="peer.label"
      :aria-label="peer.label"
      @pointerenter="!scene.shell.mobile && (preview = peer.id)"
      @pointerleave="!scene.shell.mobile && (preview = '')"
      @click="peer.onSelect()"
    >
      <DeviceAvatar
        :avatar="peer.avatar"
        :away="peer.away"
        :mobile="scene.shell.mobile"
        class="rounded-full ring-primary group-hover:ring group-aria-expanded:ring"
      />
    </UButton>
    <UDropdownMenu v-if="peers.length > limit" :items="peers.slice(limit)" :modal="false">
      <template #peer-leading="{ item }">
        <DeviceAvatar :avatar="item.avatar" :away="item.away" />
      </template>
      <UButton
        variant="ghost"
        color="neutral"
        size="xs"
        :title="t('settings.devices')"
        :aria-label="t('settings.devices')"
      >
        +{{ peers.length - limit }}
      </UButton>
    </UDropdownMenu>
  </div>
</template>
