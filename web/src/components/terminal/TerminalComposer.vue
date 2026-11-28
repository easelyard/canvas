<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import NoteEditor from '../notes/NoteEditor.vue'
import EditorActions from '../notes/EditorActions.vue'
import SaveStatus from '../SaveStatus.vue'
import TerminalDropDown from './TerminalDropDown.vue'
import {
  composerHasContent,
  sentFiles,
  composerOwner,
  editComposer,
  flushComposer,
  insertComposerAttachment,
  saveComposer,
  useComposer,
  type ComposerTarget,
} from '../../composables/terminal/composers'
import { notify } from '../../composables/notify'

const props = defineProps<{
  target: ComposerTarget
  canSend: boolean
  mobile?: boolean
  error?: string
  holdKeyboard?: () => ((returned: boolean) => void) | undefined
  holdInput?: () => (() => void) | undefined
}>()
const emit = defineEmits<{
  close: []
  send: [composer: string, version: number, files: string[]]
  edited: []
  keyboard: [editor?: HTMLElement]
}>()
const { t } = useI18n()
const composer = useComposer(() => props.target)
const owner = computed(() => composerOwner(props.target))
const editor = ref<InstanceType<typeof NoteEditor>>()
const hasText = computed(() => composerHasContent(composer.value.content))
const sending = ref(false)
// On mobile the terminal keyboard controller moves the system IME into the editor in place;
// a tap on the editor asks for it again after it was refused.
function claimKeyboard() {
  const element = editor.value?.element()
  if (props.mobile && element) emit('keyboard', element)
}
async function send() {
  if (!props.canSend || !hasText.value || sending.value || editor.value?.pending) return
  // Terminal keystrokes wait from here until dispatch, where the delivery holds them until its paste.
  const release = props.holdInput?.()
  // Return the IME before the draft turns read-only so it never closes under the editor.
  if (props.mobile) emit('keyboard')
  // The draft is read-only from flush to dispatch, so no keystroke can follow the sent version.
  sending.value = true
  try {
    const view = await flushComposer(props.target)
    if (view?.id) emit('send', view.id, view.version, sentFiles(view.content, view.attachments))
  } catch (error) {
    notify.error(error)
  } finally {
    sending.value = false
    release?.()
  }
  // A send that did not collapse the composer, or was refused at once, takes the IME back.
  await nextTick()
  claimKeyboard()
}
function keydown(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
    event.preventDefault()
    event.stopPropagation()
    void send()
  }
}
onMounted(() => {
  void nextTick(() => {
    claimKeyboard()
    editor.value?.focus()
  })
})
onBeforeUnmount(() => saveComposer(props.target))
defineExpose({ send })
</script>

<template>
  <TerminalDropDown
    class="terminal-composer"
    storage="canvas:composer-height"
    :label="t('terminal.composer.title')"
    :mobile="mobile"
    @close="emit('close')"
    @keydown.capture="keydown"
  >
    <div class="terminal-composer-editor" @click="!sending && claimKeyboard()">
      <NoteEditor
        ref="editor"
        :content="composer.content"
        :attachments="composer.attachments"
        :owner="owner"
        :scroll-key="owner.key"
        :can-persist="() => false"
        :read-only="sending"
        placeholder=""
        :hold-keyboard="holdKeyboard"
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
      class="terminal-composer-actions"
      :editor="editor"
      :mobile="mobile"
      :disabled="sending"
    >
      <UButton
        color="neutral"
        variant="ghost"
        :size="mobile ? 'lg' : 'sm'"
        square
        :title="t('terminal.composer.attach')"
        :aria-label="t('terminal.composer.attach')"
        :disabled="editor?.pending"
        icon="i-lucide-paperclip"
        @click="editor?.chooseFiles()"
      />
      <template #end>
        <SaveStatus :owner="owner.key" :size="mobile ? 'lg' : 'sm'" />
        <UButton
          color="primary"
          variant="ghost"
          :size="mobile ? 'lg' : 'sm'"
          square
          class="terminal-composer-send"
          :title="t('terminal.composer.send')"
          :aria-label="t('terminal.composer.send')"
          :disabled="!canSend || !hasText || editor?.pending"
          :loading="sending"
          icon="i-lucide-send"
          @click="send"
        />
      </template>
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
  padding: 0 12px 4px;
  color: var(--ui-error);
  font-size: var(--text-sm);
}
</style>
