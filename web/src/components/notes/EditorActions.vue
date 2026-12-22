<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import UTheme from '@nuxt/ui/components/Theme.vue'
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
  <div v-card-control data-preserve-content-focus class="editor-actions" @pointerdown.prevent>
    <UTheme
      v-if="!readOnly"
      :props="{
        button: {
          color: 'neutral',
          variant: 'ghost',
          size: mobile ? 'lg' : 'sm',
          class: mobile ? 'touch-target shrink-0' : 'shrink-0',
        },
      }"
    >
      <div class="editor-tools">
        <UButton
          :title="t('terminal.composer.attach')"
          :aria-label="t('terminal.composer.attach')"
          :disabled="disabled || editor?.pending"
          icon="i-lucide-paperclip"
          @click="editor?.chooseFiles()"
        />
        <UButton
          icon="i-lucide-clipboard-paste"
          :title="t('common.paste')"
          :aria-label="t('common.paste')"
          :disabled="disabled || editor?.pending"
          @click="editor?.paste()"
        />
        <UButton
          icon="i-lucide-undo-2"
          :title="t('common.undo')"
          :aria-label="t('common.undo')"
          :disabled="disabled || !editor?.canUndo"
          @click="editor?.undo()"
        />
        <UButton
          icon="i-lucide-redo-2"
          :title="t('common.redo')"
          :aria-label="t('common.redo')"
          :disabled="disabled || !editor?.canRedo"
          @click="editor?.redo()"
        />
      </div>
    </UTheme>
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
  gap: 0.25rem;
  padding: 0 0.5rem 0.25rem;
}
.editor-tools {
  display: flex;
  min-width: 0;
  gap: 0.25rem;
  overflow-x: auto;
  scrollbar-width: thin;
}
</style>
