<script setup lang="ts">
import UAvatar from '@nuxt/ui/components/Avatar.vue'
import UButton from '@nuxt/ui/components/Button.vue'
import UDropdownMenu from '@nuxt/ui/components/DropdownMenu.vue'
import UIcon from '@nuxt/ui/components/Icon.vue'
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
      class="relative rounded-full p-0 hover:ring hover:ring-primary"
      :title="peer.label"
      :aria-label="peer.label"
      @pointerenter="!scene.shell.mobile && (preview = peer.id)"
      @pointerleave="!scene.shell.mobile && (preview = '')"
      @focus="!scene.shell.mobile && (preview = peer.id)"
      @blur="!scene.shell.mobile && (preview = '')"
      @click="peer.onSelect()"
    >
      <UAvatar v-bind="peer.avatar" size="xs" />
      <UIcon
        v-if="peer.away"
        name="i-lucide-clock-3"
        class="absolute -end-0.5 -bottom-0.5 size-3 rounded-full bg-default text-muted ring ring-default"
      />
    </UButton>
    <UDropdownMenu v-if="peers.length > limit" :items="peers.slice(limit)" :modal="false">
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
