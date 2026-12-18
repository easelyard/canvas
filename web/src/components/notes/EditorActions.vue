<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import type NoteEditor from './NoteEditor.vue'

defineProps<{
  editor?: InstanceType<typeof NoteEditor>
  mobile?: boolean
  disabled?: boolean
}>()
const { t } = useI18n()
</script>

<template>
  <div class="editor-actions" :class="{ mobile }" @pointerdown.prevent>
    <div class="editor-tools">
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
    <slot />
  </div>
</template>

<style scoped>
.editor-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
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
.mobile :deep(button) {
  min-width: 44px;
  min-height: 44px;
  justify-content: center;
}
</style>
