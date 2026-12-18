<script setup lang="ts">
import UAvatar from '@nuxt/ui/components/Avatar.vue'
import UButton from '@nuxt/ui/components/Button.vue'
import UDropdownMenu from '@nuxt/ui/components/DropdownMenu.vue'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useCanvasScene } from '../../composables/canvas/scene/scene'
import { avatarProps } from '../../composables/workspace/presence'
const scene = useCanvasScene()
const { t } = useI18n()
const limit = computed(() => (scene.shell.sidebarDrawer ? 1 : 3))
const choices = computed(() =>
  scene.peers.value.map(({ id, name, avatar, canvas, camera, view, page, nodeId }) => ({
    label: name + ' · ' + scene.workspace.canvasName(canvas),
    id,
    avatar: avatarProps(name, avatar),
    onSelect: () =>
      scene.visit(
        canvas,
        nodeId &&
          scene.workspace.canvases.find((c) => c.id === canvas)?.nodes.some((n) => n.id === nodeId)
          ? { fitNodeId: nodeId }
          : { location: { camera, view, page } },
      ),
  })),
)
</script>
<template>
  <div
    v-if="choices.length"
    class="flex shrink-0 items-center gap-1"
    :inert="scene.workspace.pending || scene.layout.editing.value || undefined"
  >
    <UButton
      v-for="peer in choices.slice(0, limit)"
      :key="peer.id"
      variant="ghost"
      color="neutral"
      class="rounded-full p-0 hover:ring hover:ring-primary"
      :title="peer.label"
      :aria-label="peer.label"
      @click="peer.onSelect()"
    >
      <UAvatar v-bind="peer.avatar" size="xs" />
    </UButton>
    <UDropdownMenu v-if="choices.length > limit" :items="choices.slice(limit)" :modal="false">
      <UButton
        variant="ghost"
        color="neutral"
        size="xs"
        :title="t('settings.devices')"
        :aria-label="t('settings.devices')"
      >
        +{{ choices.length - limit }}
      </UButton>
    </UDropdownMenu>
  </div>
</template>
