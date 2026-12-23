<script setup lang="ts">
import { computed, defineAsyncComponent, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import UModal from '../CanvasModal.vue'
import UButton from '@nuxt/ui/components/Button.vue'
import UCheckbox from '@nuxt/ui/components/Checkbox.vue'
import SegmentedControl from '../SegmentedControl.vue'
import { uuid } from '../../api/api'
import {
  buildRichPaste,
  type ChosenPaste,
  type RichPaste,
  type RichPasteOptions,
} from '../../utils/terminal/rich-paste'
import { sectionBreaks, splitRules } from '../../../../shared/sections'
import { MAX_PASTE_PARTS, MAX_UPLOAD_BEGIN_BYTES } from '../../../../shared/paste'

const NoteRenderer = defineAsyncComponent(() => import('../notes/NoteRenderer.vue'))
const props = defineProps<{
  paste: RichPaste
  /** How much text a note has room for; without it, the paste goes to a terminal. */
  room?: number
}>()
const emit = defineEmits<{ close: [chosen?: ChosenPaste] }>()
const { t } = useI18n()
const markdown = ref(true)
const keep = ref(true)
const split = ref(false)
const attachments = ref<RichPasteOptions['attachments']>('markdown')
const inNote = props.room !== undefined
const canConvert = JSON.stringify(props.paste.markdown) !== JSON.stringify(props.paste.plain)
// These ids are for the preview alone: files upload once the paste is confirmed.
const chips = inNote
  ? props.paste.attachments.map(({ name }) => ({ id: uuid(), filename: name }))
  : undefined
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
const result = computed(() =>
  buildRichPaste(
    props.paste,
    {
      text: markdown.value ? 'markdown' : 'plain',
      attachments: inNote ? (keep.value ? 'path' : 'skip') : attachments.value,
    },
    chips,
  ),
)
const separated = computed(() => (inNote ? splitRules(result.value.preview) : ''))
const count = computed(() => sectionBreaks(separated.value).length + 1)
const preview = computed(() =>
  split.value && count.value > 1 ? separated.value : result.value.preview,
)
const error = computed(() => {
  const value = result.value
  if (value.missing)
    return t(inNote ? 'terminal.richPaste.missingEditor' : 'terminal.richPaste.missing')
  if (props.room !== undefined)
    return preview.value.length > props.room ? t('panels.note.tooLong') : ''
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
function confirm() {
  emit('close', {
    ...result.value,
    preview: preview.value,
    split: split.value && count.value > 1,
  })
}
</script>

<template>
  <UModal
    :title="t('terminal.richPaste.title')"
    :ui="{
      content: 'rich-paste-modal [--dialog-width:40rem]',
      body: 'rich-paste-body',
      footer: 'justify-end gap-2',
    }"
  >
    <template #body>
      <div data-paste-preview class="rich-paste-preview" tabindex="0">
        <NoteRenderer v-if="inNote" :content="preview" :attachments="chips" :ui="{ base: 'p-0' }" />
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
          v-if="inNote && paste.attachments.length"
          v-model="keep"
          :label="t('terminal.richPaste.keep')"
        />
        <UCheckbox
          v-if="count > 1"
          v-model="split"
          :label="t('terminal.richPaste.split', { count })"
        />
        <SegmentedControl
          v-if="!inNote"
          v-model="attachments"
          :items="attachmentItems"
          :label="t('terminal.richPaste.attachments')"
        />
      </div>
      <p v-if="error" class="rich-paste-error" role="alert">{{ error }}</p>
    </template>
    <template #footer>
      <UButton color="neutral" variant="outline" @click="emit('close')">
        {{ t('common.cancel') }}
      </UButton>
      <UButton :disabled="!!error || !result.preview" @click="confirm">
        {{ t('terminal.richPaste.paste') }}
      </UButton>
    </template>
  </UModal>
</template>

<style>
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
