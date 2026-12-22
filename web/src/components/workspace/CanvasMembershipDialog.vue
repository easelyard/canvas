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
// chooser, opened by the shell inside the scene it needs.
const props = defineProps<{ target: MembershipTarget }>()
const emit = defineEmits<{ close: [] }>()
const { t } = useI18n()
const scene = useCanvasScene()
const { workspace } = scene
const membership = useMembership(scene)
</script>

<template>
  <UModal
    :open="true"
    :title="t('app.canvases')"
    :ui="{ content: '[--dialog-width:28rem]' }"
    @update:open="(open: boolean) => !open && emit('close')"
  >
    <template #body>
      <ul v-if="workspace.canvases.length" class="membership-list">
        <li v-for="canvas in workspace.canvases" :key="canvas.id">
          <UCheckbox
            :model-value="membership.member(props.target, canvas)"
            :label="canvas.name"
            :disabled="membership.busy.value"
            @update:model-value="
              (checked: boolean | 'indeterminate') =>
                membership.set(props.target, canvas, checked === true)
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
