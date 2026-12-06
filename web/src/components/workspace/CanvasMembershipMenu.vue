<script setup lang="ts">
import { computed, useTemplateRef } from 'vue'
import { useI18n } from 'vue-i18n'
import UDropdownMenu, { type DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue'
import UButton from '@nuxt/ui/components/Button.vue'
import { useCanvasScene } from '../../composables/canvas/scene/scene'
import { useCardSurface } from '../../composables/canvas/card-surface'
import {
  useMembership,
  type MembershipTarget,
} from '../../composables/workspace/membership-actions'

// Which custom canvases show this card: a checkbox each, ticked where it is on one. Overview and
// the working set hold windows by themselves, so they are not memberships a person chooses.
const props = defineProps<{ target: MembershipTarget; label?: string; icon?: string }>()
const { t } = useI18n()
const scene = useCanvasScene()
const { workspace } = scene
const membership = useMembership(scene)
const trigger = useTemplateRef<HTMLElement>('trigger')
const items = computed<DropdownMenuItem[]>(() =>
  workspace.canvases.length
    ? workspace.canvases.map((canvas) => ({
        type: 'checkbox' as const,
        label: canvas.name,
        icon: 'i-lucide-panels-top-left',
        checked: membership.member(props.target, canvas),
        disabled: membership.busy.value,
        onSelect: (event: Event) => event.preventDefault(),
        onUpdateChecked: (checked: boolean) => void membership.set(props.target, canvas, checked),
      }))
    : [
        {
          label: t('app.canvasesEmpty'),
          icon: 'i-lucide-panels-top-left',
          disabled: true,
        },
      ],
)
const { open, content, ui } = useCardSurface({
  trigger,
  mobile: () => false,
  items: () => items.value,
  content: { side: 'bottom', align: 'end' },
  ui: { content: 'membership-menu min-w-[180px]' },
})
</script>

<template>
  <UDropdownMenu v-model:open="open" :items="items" :content="content" :ui="ui">
    <span ref="trigger" class="membership-trigger">
      <slot :open="open">
        <UButton
          class="card-canvases"
          icon="i-lucide-layout-grid"
          color="neutral"
          variant="ghost"
          :label="label"
          :title="label || t('app.canvases')"
          :aria-label="label || t('app.canvases')"
          :active="open"
        />
      </slot>
    </span>
  </UDropdownMenu>
</template>

<style scoped>
.membership-trigger {
  display: inline-flex;
}
</style>
