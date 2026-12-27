<script setup lang="ts">
import type { TerminalRef } from '../../../../shared/ids'
import { computed, nextTick, onMounted, onUnmounted, ref, useTemplateRef, watch } from 'vue'
import { sectionAt } from '../../../../shared/sections'
import { useI18n } from 'vue-i18n'
import NoteEditor from '../notes/NoteEditor.vue'
import EditorActions from '../notes/EditorActions.vue'
import SaveStatus from '../SaveStatus.vue'
import TerminalDropDown from './TerminalDropDown.vue'
import {
  composerOwner,
  editComposer,
  flushComposer,
  insertComposerAttachment,
  saveComposer,
  useComposer,
} from '../../composables/terminal/composers'
import type { TerminalHandle } from '../../composables/terminal/terminal-mount'
import type { TerminalStatus } from '../../composables/terminal/terminal-session'
import { composerHasContent, sentFiles } from '../../utils/terminal/composer-content'
import { notify } from '../../composables/notify'

const { target, status, canSend, readOnly, mobile, touchKeyboard, terminal } = defineProps<{
  target: TerminalRef
  terminal?: TerminalHandle
  status: TerminalStatus
  canSend: boolean
  mobile: boolean
  /** The terminal types with Canvas's touch keyboard, which the editor borrows. */
  touchKeyboard: boolean
  readOnly: boolean
}>()
const emit = defineEmits<{ close: [] }>()
const { t } = useI18n()
const composer = useComposer(() => target)
const owner = computed(() => composerOwner(target))
const editor = useTemplateRef<InstanceType<typeof NoteEditor>>('editor')
const dropDown = useTemplateRef<InstanceType<typeof TerminalDropDown>>('dropDown')
const storing = ref(false)
/** This draft is being stored or sent. */
const busy = computed(() => storing.value || status.composerSending)
const ready = computed(() => canSend && !readOnly && !busy.value && !editor.value?.pending)
// The terminal's touch keyboard moves the system IME into the editor in place;
// a tap on the editor asks for it again after it was refused.
function claimKeyboard() {
  const element = editor.value?.element()
  if (!readOnly && touchKeyboard && element)
    terminal?.composerKeyboard(element, () => emit('close'))
}
/** The file picker borrows the foreground, not the open keyboard. */
const holdKeyboard = () => terminal?.holdKeyboardForPicker()
function change(content: string, base: string) {
  // The word an editor still composes when its window closes has nowhere to go.
  if (terminal?.closed()) return
  editComposer(target, content, base)
  terminal?.composerEdited()
}
async function send(offset: number) {
  if (!ready.value) return
  // A phone's keyboard may still compose the last word; send what the editor shows.
  editor.value?.publish()
  const content = composer.value.content,
    selected = sectionAt(content, offset)
  if (!composerHasContent(selected.text)) return
  const release = terminal?.holdInput()
  storing.value = true
  try {
    const view = await flushComposer(target)
    if (!editor.value || readOnly || !canSend) return
    if (!view?.id || view.content !== content || composer.value.content !== content) {
      notify.error(t('terminal.upload.errors.draftChanged'))
      return
    }
    editor.value.expectClear(selected)
    terminal?.sendComposer(
      view.id,
      view.version,
      selected.start,
      sentFiles(selected.text, view.attachments),
    )
    dropDown.value?.revealTerminal()
  } catch (error) {
    notify.error(error)
  } finally {
    storing.value = false
    release?.()
  }
}
watch(
  () => status.composerError,
  (error) => {
    if (error) editor.value?.expectClear()
  },
)
watch(
  () => readOnly,
  (held) => {
    if (held && touchKeyboard) terminal?.composerKeyboard()
  },
)
function keydown(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
    event.preventDefault()
    event.stopPropagation()
    if (editor.value) void send(editor.value.offset())
  }
}
onMounted(() => {
  void nextTick(() => {
    if (
      readOnly ||
      (touchKeyboard && !status.keyboardRequested && composerHasContent(composer.value.content))
    )
      return
    claimKeyboard()
    editor.value?.focus()
  })
})
// By now the editor has given its last word.
onUnmounted(() => saveComposer(target))
defineExpose({
  claimKeyboard,
  focus: () => editor.value?.resume(),
  menu: computed(() => editor.value?.menu ?? []),
})
</script>

<template>
  <TerminalDropDown
    ref="dropDown"
    class="terminal-composer"
    storage="canvas:composer-height"
    :label="t('terminal.composer.title')"
    :mobile="mobile"
    @close="emit('close')"
    @keydown.capture="keydown"
  >
    <div class="terminal-composer-editor" @click="claimKeyboard()">
      <NoteEditor
        ref="editor"
        :content="composer.content"
        :attachments="composer.attachments"
        :owner="owner"
        :read-only="readOnly"
        :send="send"
        :can-send="ready"
        placeholder=""
        :hold-keyboard="touchKeyboard ? holdKeyboard : undefined"
        :insert-attachment="(value) => insertComposerAttachment(target, value)"
        @change="change"
        @flush="saveComposer(target)"
      />
    </div>
    <p v-if="status.composerError" class="terminal-composer-error" role="alert">
      {{ status.composerError }}
    </p>
    <EditorActions
      :read-only="readOnly"
      class="terminal-composer-actions"
      :editor="editor"
      :mobile="mobile"
      :disabled="busy"
    >
      <SaveStatus :owner="owner.key" :size="mobile ? 'lg' : 'sm'" />
    </EditorActions>
  </TerminalDropDown>
</template>

<style scoped>
.terminal-composer-editor {
  position: relative;
  flex: 1;
  min-height: 0;
}
.terminal-composer-error {
  margin: 0;
  padding: 0 0.75rem 0.25rem;
  color: var(--ui-error);
  font-size: var(--text-sm);
}
</style>
