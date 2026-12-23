<script setup lang="ts">
import { computed, defineAsyncComponent, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import UModal from '../CanvasModal.vue'
import UButton from '@nuxt/ui/components/Button.vue'
import UCheckbox from '@nuxt/ui/components/Checkbox.vue'
import SegmentedControl from '../SegmentedControl.vue'
import { uuid } from '../../api/api'
import { buildRichPaste, type RichPasteOptions } from '../../utils/terminal/rich-paste'
import { richPasteRequest } from '../../composables/terminal/rich-paste-dialog'
import { sectionBreaks, splitRules } from '../../../../shared/sections'
import { MAX_PASTE_PARTS, MAX_UPLOAD_BEGIN_BYTES } from '../../../../shared/paste'

const NoteRenderer = defineAsyncComponent(() => import('../notes/NoteRenderer.vue'))
const { t } = useI18n()
const markdown = ref(true)
const keep = ref(true)
const split = ref(false)
const attachments = ref<RichPasteOptions['attachments']>('markdown')
const editor = computed(() => richPasteRequest.value?.editorLimit !== undefined)
const model = computed(() => richPasteRequest.value?.model)
const canConvert = computed(() => {
  const value = model.value
  return value && JSON.stringify(value.markdown) !== JSON.stringify(value.plain)
})
// Preview-only ids belong to the clipboard snapshot. Upload starts after confirmation.
const chips = computed(() =>
  editor.value
    ? model.value?.attachments.map(({ name }) => ({ id: uuid(), filename: name }))
    : undefined,
)
watch(richPasteRequest, () => {
  markdown.value = keep.value = true
  split.value = false
  attachments.value = 'markdown'
})
function setMarkdown(value: boolean | 'indeterminate') {
  const enabled = value === true
  markdown.value = enabled
  if (!enabled && attachments.value === 'markdown') attachments.value = 'path'
}
const attachmentItems = computed(() => [
  { label: t('terminal.richPaste.links'), value: 'markdown' as const, disabled: !markdown.value },
  { label: t('terminal.richPaste.paths'), value: 'path' as const },
  { label: t('terminal.richPaste.skip'), value: 'skip' as const },
])
const result = computed(
  () =>
    model.value &&
    buildRichPaste(
      model.value,
      {
        text: markdown.value ? 'markdown' : 'plain',
        attachments: editor.value ? (keep.value ? 'path' : 'skip') : attachments.value,
      },
      chips.value,
    ),
)
const separated = computed(() => (editor.value ? splitRules(result.value?.preview ?? '') : ''))
const count = computed(() => sectionBreaks(separated.value).length + 1)
const preview = computed(() =>
  split.value && count.value > 1 ? separated.value : (result.value?.preview ?? ''),
)
const error = computed(() => {
  const value = result.value
  if (!value) return ''
  if (value.missing)
    return t(editor.value ? 'terminal.richPaste.missingEditor' : 'terminal.richPaste.missing')
  const limit = richPasteRequest.value?.editorLimit
  if (limit !== undefined) return preview.value.length > limit ? t('panels.note.tooLong') : ''
  const message = {
    type: 'upload-begin',
    id: '00000000-0000-0000-0000-000000000000',
    files: value.files.map((file) => ({ name: file.name, size: file.size })),
    parts: value.parts,
  }
  return value.parts.length > MAX_PASTE_PARTS ||
    value.files.length > 64 ||
    new TextEncoder().encode(JSON.stringify(message)).length > MAX_UPLOAD_BEGIN_BYTES
    ? t('terminal.richPaste.tooLarge')
    : ''
})
function close(open = false) {
  if (!open) richPasteRequest.value?.dismiss()
}
function confirm() {
  const request = richPasteRequest.value,
    value = result.value
  if (!request || !value?.preview || error.value) return
  const paste = { ...value, preview: preview.value, split: split.value && count.value > 1 }
  request.dismiss()
  request.submit(paste)
}
const content = {
  onCloseAutoFocus: (event: Event) => event.preventDefault(),
  onEscapeKeyDown: (event: Event) => event.stopPropagation(),
}
</script>

<template>
  <UModal
    v-if="richPasteRequest"
    :open="true"
    :transition="false"
    :title="t('terminal.richPaste.title')"
    :description="undefined"
    :content="content"
    :ui="{ content: 'rich-paste-modal', body: 'rich-paste-body', footer: 'justify-end gap-2' }"
    @update:open="close"
  >
    <template #body>
      <div data-paste-preview class="rich-paste-preview" tabindex="0">
        <NoteRenderer v-if="editor" :content="preview" :attachments="chips" :ui="{ base: 'p-0' }" />
        <template v-else>{{ preview }}</template>
      </div>
      <div class="flex flex-wrap items-center gap-x-5 gap-y-2">
        <UCheckbox
          v-if="canConvert"
          :model-value="markdown"
          :label="t('terminal.richPaste.markdown')"
          @update:model-value="setMarkdown"
        />
        <UCheckbox
          v-if="editor && model?.attachments.length"
          v-model="keep"
          :label="t('terminal.richPaste.keep')"
        />
        <UCheckbox
          v-if="count > 1"
          v-model="split"
          :label="t('terminal.richPaste.split', { count })"
        />
        <SegmentedControl
          v-if="!editor"
          v-model="attachments"
          :items="attachmentItems"
          :label="t('terminal.richPaste.attachments')"
        />
      </div>
      <p v-if="error" class="rich-paste-error" role="alert">{{ error }}</p>
    </template>
    <template #footer>
      <UButton color="neutral" variant="outline" @click="close()">{{ t('common.cancel') }}</UButton>
      <UButton :disabled="!!error || !result?.preview" @click="confirm">
        {{ t('terminal.richPaste.paste') }}
      </UButton>
    </template>
  </UModal>
</template>

<style>
.rich-paste-modal {
  --paste-safe-top: var(--mobile-safe-top, var(--ui-safe-top));
  --paste-safe-bottom: var(--mobile-safe-bottom, var(--ui-safe-bottom));
  position: fixed;
  left: calc(
    var(--mobile-left, 0px) +
      (var(--mobile-width, var(--ui-viewport-width)) + var(--ui-safe-left) - var(--ui-safe-right)) /
      2
  );
  top: calc(
    var(--dialog-top) + (var(--dialog-height) + var(--paste-safe-top) - var(--paste-safe-bottom)) /
      2
  );
  translate: -50% -50%;
  width: min(
    40rem,
    calc(
      var(--mobile-width, var(--ui-viewport-width)) - 1.5rem - var(--ui-safe-left) -
        var(--ui-safe-right)
    )
  );
  max-width: none;
  max-height: calc(
    var(--dialog-height) - 1.5rem - var(--paste-safe-top) - var(--paste-safe-bottom)
  );
  overflow: hidden;
}
.rich-paste-body {
  min-height: 0;
  overflow: auto;
  overscroll-behavior: contain;
  display: flex;
  flex-direction: column;
  gap: 1rem;
}
.rich-paste-preview {
  margin: 0;
  min-height: 7.5rem;
  max-height: 45dvh;
  flex-shrink: 0;
  overflow: auto;
  overscroll-behavior: contain;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  tab-size: 4;
  border: 1px solid var(--ui-border);
  border-radius: calc(var(--ui-radius) * 2);
  padding: 1rem;
  background: var(--ui-bg-muted);
  font-family: var(--content-font-family);
  font-feature-settings: var(--content-font-features);
  font-size: var(--text-base);
  line-height: 1.7;
  color: var(--ui-text);
  user-select: text;
}
.rich-paste-error {
  margin: 0;
  color: var(--ui-error);
  font-size: var(--text-sm);
  line-height: 1.5;
}
</style>
