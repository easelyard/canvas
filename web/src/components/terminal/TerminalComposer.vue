<script setup lang="ts">
import type { TerminalRef } from '../../../../shared/ids'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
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
import { composerHasContent, sentFiles } from '../../utils/terminal/composer-content'
import { notify } from '../../composables/notify'

const props = defineProps<{
  target: TerminalRef
  canSend: boolean
  mobile?: boolean
  keyboardOpen?: boolean
  error?: string
  readOnly: boolean
  sending: boolean
  terminal?: TerminalHandle
}>()
const emit = defineEmits<{
  close: []
  send: [composer: string, version: number, offset: number, files: string[]]
  edited: []
}>()
const { t } = useI18n()
const composer = useComposer(() => props.target)
const owner = computed(() => composerOwner(props.target))
const editor = ref<InstanceType<typeof NoteEditor>>()
const dropDown = ref<InstanceType<typeof TerminalDropDown>>()
const busy = ref(false)
const ready = computed(
  () => props.canSend && !props.readOnly && !props.sending && !busy.value && !editor.value?.pending,
)
// On mobile the terminal keyboard controller moves the system IME into the editor in place;
// a tap on the editor asks for it again after it was refused.
function claimKeyboard() {
  const element = editor.value?.element()
  if (!props.readOnly && props.mobile && element)
    props.terminal?.composerKeyboard(element, () => emit('close'))
}
/** The file picker borrows the foreground, not the open keyboard. */
const holdKeyboard = () => props.terminal?.holdKeyboardForPicker()
async function send(offset: number) {
  if (!ready.value) return
  const content = composer.value.content,
    selected = sectionAt(content, offset)
  if (!composerHasContent(selected.text)) return
  const release = props.terminal?.holdInput()
  busy.value = true
  try {
    const view = await flushComposer(props.target)
    if (!editor.value || props.readOnly || !props.canSend) return
    if (!view?.id || view.content !== content || composer.value.content !== content) {
      notify.error(t('terminal.upload.errors.draftChanged'))
      return
    }
    editor.value.expectClear(selected)
    emit('send', view.id, view.version, selected.start, sentFiles(selected.text, view.attachments))
    dropDown.value?.revealTerminal()
  } catch (error) {
    notify.error(error)
  } finally {
    busy.value = false
    release?.()
  }
}
watch(
  () => props.error,
  (error) => {
    if (error) editor.value?.expectClear()
  },
)
watch(
  () => props.readOnly,
  (held) => {
    if (held && props.mobile) props.terminal?.composerKeyboard()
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
      props.readOnly ||
      (props.mobile && !props.keyboardOpen && composerHasContent(composer.value.content))
    )
      return
    claimKeyboard()
    editor.value?.focus()
  })
})
onBeforeUnmount(() => saveComposer(props.target))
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
        :scroll-key="owner.key"
        :can-persist="() => false"
        :read-only="readOnly"
        :send="send"
        :can-send="ready"
        placeholder=""
        :hold-keyboard="mobile ? holdKeyboard : undefined"
        :insert-attachment="(value) => insertComposerAttachment(target, value)"
        @change="
          (value) => {
            editComposer(target, value)
            emit('edited')
          }
        "
        @flush="saveComposer(target)"
      />
    </div>
    <p v-if="error" class="terminal-composer-error" role="alert">{{ error }}</p>
    <EditorActions
      :read-only="readOnly"
      class="terminal-composer-actions"
      :editor="editor"
      :mobile="mobile"
      :disabled="sending || busy"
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
