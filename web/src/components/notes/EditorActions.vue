<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import NoteSection from './NoteSection.vue'
import { vCardControl } from '../../composables/canvas/card-control'
import type NoteEditor from './NoteEditor.vue'

defineProps<{
  editor?: InstanceType<typeof NoteEditor>
  mobile?: boolean
  disabled?: boolean
  readOnly?: boolean
}>()
const { t } = useI18n()
</script>

<template>
  <div
    v-card-control
    data-preserve-content-focus
    class="editor-actions"
    :class="{ mobile }"
    @pointerdown.prevent
  >
    <div v-if="!readOnly" class="editor-tools">
      <UButton
        color="neutral"
        variant="ghost"
        :size="mobile ? 'lg' : 'sm'"
        square
        :title="t('terminal.composer.attach')"
        :aria-label="t('terminal.composer.attach')"
        :disabled="disabled || editor?.pending"
        icon="i-lucide-paperclip"
        @click="editor?.chooseFiles()"
      />
      <UButton
        color="neutral"
        variant="ghost"
        :size="mobile ? 'lg' : 'sm'"
        square
        icon="i-lucide-clipboard-paste"
        :title="t('common.paste')"
        :aria-label="t('common.paste')"
        :disabled="disabled || editor?.pending"
        @click="editor?.paste()"
      />
      <UButton
        color="neutral"
        variant="ghost"
        :size="mobile ? 'lg' : 'sm'"
        square
        icon="i-lucide-undo-2"
        :title="t('common.undo')"
        :aria-label="t('common.undo')"
        :disabled="disabled || !editor?.canUndo"
        @click="editor?.undo()"
      />
      <UButton
        color="neutral"
        variant="ghost"
        :size="mobile ? 'lg' : 'sm'"
        square
        icon="i-lucide-redo-2"
        :title="t('common.redo')"
        :aria-label="t('common.redo')"
        :disabled="disabled || !editor?.canRedo"
        @click="editor?.redo()"
      />
    </div>
    <div class="ms-auto flex shrink-0 items-center gap-0.5">
      <slot />
      <NoteSection v-if="editor?.single" v-bind="editor.single" />
    </div>
  </div>
</template>

<style scoped>
.editor-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex: none;
  gap: 2px;
  padding: 0 6px 2px;
}
.editor-tools {
  display: flex;
  min-width: 0;
  gap: 2px;
  overflow-x: auto;
  scrollbar-width: thin;
}
.editor-tools :deep(button) {
  flex-shrink: 0;
}
.mobile .editor-tools :deep(button) {
  min-width: 44px;
  min-height: 44px;
  justify-content: center;
}
</style>
