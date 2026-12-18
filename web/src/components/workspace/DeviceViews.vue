<script setup lang="ts">
import UAvatar from '@nuxt/ui/components/Avatar.vue'
import UButton from '@nuxt/ui/components/Button.vue'
import UDropdownMenu from '@nuxt/ui/components/DropdownMenu.vue'
import UIcon from '@nuxt/ui/components/Icon.vue'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useCanvasScene } from '../../composables/canvas/scene/scene'
import { useTimeFormat } from '../../composables/time-format'
import { visitDeviceView } from '../../composables/workspace/presence'
const scene = useCanvasScene()
const { t } = useI18n()
const time = useTimeFormat()
const { peers, preview } = scene.presence
const limit = computed(() => (scene.shell.sidebarDrawer ? 1 : 3))
const choices = computed(() =>
  peers.value.map(({ id, name, avatar, color, views, recent }) => {
    const view = views[0] ?? recent[0]!
    const label = [
      name,
      view.canvasName,
      view.resourceName,
      !views.length && time.when(view.activeAt),
    ]
      .filter(Boolean)
      .join(' · ')
    return {
      id,
      label,
      avatar: { src: avatar, alt: name },
      color,
      view,
      away: !views.length,
      onSelect: () => {
        preview.value = undefined
        return visitDeviceView(scene, view)
      },
    }
  }),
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
      class="relative rounded-full p-0 hover:ring hover:ring-primary"
      :title="peer.label"
      :aria-label="peer.label"
      @pointerenter="preview = peer"
      @pointerleave="preview = undefined"
      @focus="preview = peer"
      @blur="preview = undefined"
      @click="peer.onSelect()"
    >
      <UAvatar v-bind="peer.avatar" size="xs" />
      <UIcon
        v-if="peer.away"
        name="i-lucide-clock-3"
        class="absolute -end-0.5 -bottom-0.5 size-3 rounded-full bg-default text-muted ring ring-default"
      />
    </UButton>
    <UDropdownMenu
      v-if="choices.length > limit"
      :items="
        choices.slice(limit).map(({ label, avatar, onSelect }) => ({ label, avatar, onSelect }))
      "
      :modal="false"
    >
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
