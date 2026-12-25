<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, useTemplateRef } from 'vue'
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import UIcon from '@nuxt/ui/components/Icon.vue'
import CanvasModal from '../CanvasModal.vue'
import type { TerminalHandle } from '../../composables/terminal/terminal-mount'

// The terminal's text in a field of the system's own, for the selection a touch screen gives.
const { terminal } = defineProps<{ terminal: TerminalHandle }>()
const emit = defineEmits<{ close: [] }>()
const { t } = useI18n()
const text = ref('')
const loading = ref(false)
const failed = ref(false)
const selected = ref(false)
const field = useTemplateRef<HTMLTextAreaElement>('field')
const closed = new AbortController()

// Before the dialog opens: a dialog closes a keyboard that is not suspended.
terminal.suspendKeyboard(true)
terminal.setModifiers({})
onBeforeUnmount(() => {
  closed.abort()
  terminal.suspendKeyboard(false)
})

async function load() {
  loading.value = true
  failed.value = false
  try {
    text.value = await terminal.readText(closed.signal)
  } catch {
    failed.value = true
  }
  loading.value = false
  await nextTick()
  field.value?.focus({ preventScroll: true })
}
void load()

function selection() {
  const { value = '', selectionStart = 0, selectionEnd = 0 } = field.value ?? {}
  return value.slice(selectionStart, selectionEnd)
}
function selectionChanged() {
  selected.value = !!selection()
}
</script>

<template>
  <CanvasModal
    open
    :transition="false"
    :title="t('terminal.keyboard.selectText')"
    :content="{ onCloseAutoFocus: (event) => event.preventDefault() }"
    :ui="{
      content:
        'mobile-text-sheet h-[min(32.5rem,calc(var(--dialog-frame-height)-1.5rem))] [--dialog-width:37.5rem]',
      header: 'shrink-0 px-4 py-3',
      title: 'text-sm font-medium',
      body: 'flex flex-1 min-h-0 p-0 sm:p-0',
      footer: 'shrink-0 justify-end gap-2 p-2',
      close: 'min-w-11 min-h-11',
    }"
    @update:open="emit('close')"
  >
    <template #body>
      <div v-if="loading" class="text-status" role="status">
        <UIcon
          name="i-lucide-loader-circle"
          class="spinner size-3.5 shrink-0 motion-safe:animate-spin"
        />
        {{ t('common.loading') }}
      </div>
      <div v-else-if="failed" class="text-status" role="alert">
        {{ t('panels.scan.incomplete') }}
        <UButton
          color="neutral"
          variant="ghost"
          class="min-h-11"
          :label="t('common.retry')"
          @click="load"
        />
      </div>
      <textarea
        v-else
        ref="field"
        :value="text"
        readonly
        inputmode="none"
        :aria-label="t('terminal.keyboard.terminalText')"
        spellcheck="false"
        @select="selectionChanged"
        @pointerup="selectionChanged"
        @keyup="selectionChanged"
      />
    </template>
    <template #footer>
      <!-- The field keeps its selection while a button is pressed. -->
      <UButton
        color="neutral"
        variant="outline"
        class="min-h-11"
        :disabled="!selected"
        :label="t('terminal.keyboard.copySelection')"
        @pointerdown.prevent
        @click="terminal.copyText(selection())"
      />
      <UButton
        color="neutral"
        variant="outline"
        class="min-h-11"
        :disabled="!text"
        :label="t('terminal.keyboard.copyAll')"
        @pointerdown.prevent
        @click="terminal.copyText(text)"
      />
    </template>
  </CanvasModal>
</template>

<style scoped>
.text-status {
  display: flex;
  flex: 1;
  align-items: center;
  justify-content: center;
  gap: 0.5rem;
  padding: 0.75rem;
  color: var(--ui-text-muted);
  font-size: var(--text-base);
}
textarea {
  display: block;
  flex: 1;
  width: 100%;
  min-height: 0;
  margin: 0;
  padding: 0.75rem;
  border: 0;
  border-radius: 0;
  outline: none;
  box-shadow: none;
  background: var(--ui-bg-muted);
  color: var(--ui-text);
  font-family: var(--content-font-family);
  font-feature-settings: var(--content-font-features);
  font-size: var(--text-base);
  line-height: 1.5;
  white-space: pre-wrap;
  resize: none;
  overflow: auto;
  user-select: text;
  -webkit-user-select: text;
  touch-action: pan-y;
  -webkit-touch-callout: default;
}
</style>
