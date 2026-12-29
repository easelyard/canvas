<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import UModal from '../CanvasModal.vue'
import UButton from '@nuxt/ui/components/Button.vue'
import UCheckbox from '@nuxt/ui/components/Checkbox.vue'
import { useCanvasScene } from '../../composables/canvas/scene/scene'
import {
  useMembership,
  type MembershipTarget,
} from '../../composables/workspace/membership-actions'

// The canvases a card is on: every card's Canvases, and a window's row in Connections, open this one
// chooser.
const { target } = defineProps<{ target: MembershipTarget }>()
const emit = defineEmits<{ close: [] }>()
const { t } = useI18n()
const scene = useCanvasScene()
const { workspace } = scene
const membership = useMembership(scene)
</script>

<template>
  <UModal :title="t('app.canvases')" :ui="{ content: '[--dialog-width:28rem]' }">
    <template #body>
      <ul v-if="workspace.orderedCanvases.length" class="membership-list">
        <li v-for="canvas in workspace.orderedCanvases" :key="canvas.id">
          <UCheckbox
            :model-value="membership.member(target, canvas)"
            :label="canvas.name"
            :disabled="membership.busy.value"
            @update:model-value="
              (checked: boolean | 'indeterminate') =>
                membership.set(target, canvas, checked === true)
            "
          />
        </li>
      </ul>
      <p v-else class="text-sm text-muted">{{ t('app.canvasesEmpty') }}</p>
    </template>
    <template #footer>
      <UButton color="neutral" variant="outline" @click="emit('close')">
        {{ t('common.close') }}
      </UButton>
    </template>
  </UModal>
</template>

<style scoped>
.membership-list {
  display: grid;
  gap: 0.75rem;
}
</style>
