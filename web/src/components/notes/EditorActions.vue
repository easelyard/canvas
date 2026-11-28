<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import type NoteEditor from '../notes/NoteEditor.vue'

// The row under an editor (the composer, a note opened on a touch layout): its own actions first,
// then undo, redo and paste on touch layouts, which have no Ctrl+Z/Y/V; the end slot (save state,
// send) sits in the bottom-right corner.
const props = defineProps<{
  editor?: InstanceType<typeof NoteEditor>
  mobile?: boolean
  disabled?: boolean
}>()
const { t } = useI18n()
// Keep the editor focused, and so the IME open, when tapping a button.
function keepFocus(event: PointerEvent) {
  if (props.mobile) event.preventDefault()
}
</script>

<template>
  <div class="editor-actions" :class="{ mobile }" @pointerdown="keepFocus">
    <slot />
    <template v-if="mobile">
      <UButton
        color="neutral"
        variant="ghost"
        size="lg"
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
        size="lg"
        square
        icon="i-lucide-redo-2"
        :title="t('common.redo')"
        :aria-label="t('common.redo')"
        :disabled="disabled || !editor?.canRedo"
        @click="editor?.redo()"
      />
      <UButton
        color="neutral"
        variant="ghost"
        size="lg"
        square
        icon="i-lucide-clipboard-paste"
        :title="t('common.paste')"
        :aria-label="t('common.paste')"
        :disabled="disabled || editor?.pending"
        @click="editor?.paste()"
      />
    </template>
    <span class="editor-actions-end"><slot name="end" /></span>
  </div>
</template>

<style scoped>
.editor-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 6px 2px;
}
.editor-actions-end {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-inline-start: auto;
}
.mobile :deep(button) {
  min-width: 44px;
  min-height: 44px;
  justify-content: center;
}
</style>
