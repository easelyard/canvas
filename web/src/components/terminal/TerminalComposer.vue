<script setup lang="ts">
import type { TerminalRef } from '../../../../shared/ids'
import { computed, nextTick, onMounted, onUnmounted, ref, useTemplateRef, watch } from 'vue'
import { sectionAt, sectionByIndex, withoutSection } from '../../../../shared/sections'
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
import { composerHasContent } from '../../utils/terminal/composer-content'
import { composerSteps } from '../../utils/terminal/uploads'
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
/** The sent section is still in the queue, so it cannot be sent a second time. */
const sending = ref(false)
/** This draft is being stored or is still on its way. */
const busy = computed(() => storing.value || sending.value)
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
}
async function send(offset: number) {
  if (!ready.value) return
  // A phone's keyboard may still compose the last word; send what the editor shows.
  editor.value?.publish()
  const content = composer.value.content,
    selected = sectionAt(content, offset)
  if (!composerHasContent(selected.text)) return
  sending.value = true
  storing.value = true
  let queued = false
  try {
    const view = await flushComposer(target)
    if (!editor.value || readOnly || !canSend) return
    if (!view?.id || view.content !== content || composer.value.content !== content) {
      notify.error(t('terminal.upload.errors.draftChanged'))
      return
    }
    if (!terminal) return
    queued = true
    // Once the sent section drains, remove it with the same versioned save; a newer draft stays.
    terminal.sendComposer(composerSteps(selected.text, view.attachments ?? []), (complete) => {
      sending.value = false
      if (!complete) return
      // Clear the section the draft still holds: text composed elsewhere in the meantime stays.
      const current = composer.value.content,
        section = sectionByIndex(current, selected.index)
      if (section.text !== selected.text) return
      editor.value?.expectClear(section)
      editComposer(target, withoutSection(current, section), content)
      saveComposer(target)
    })
    dropDown.value?.revealTerminal()
  } catch (error) {
    notify.error(error)
  } finally {
    storing.value = false
    if (!queued) sending.value = false
  }
}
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
</style>
