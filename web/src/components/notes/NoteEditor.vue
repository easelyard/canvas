<script setup lang="ts">
import { computed, getCurrentInstance, h, onBeforeUnmount, ref, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import type { DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue'
import type { Editor, EditorEvents } from '@tiptap/core'
import { redoDepth, undoDepth } from '@tiptap/pm/history'
import { Decoration, type EditorView } from '@tiptap/pm/view'
import { divider, sectionBreaks } from '../../../../shared/sections'
import { copyNote } from '../../composables/notes/copy-note'
import { useNoteFiles, type NoteFileProps } from '../../composables/notes/note-files'
import { useNotePaste } from '../../composables/notes/note-paste'
import { useNoteScroll } from '../../composables/notes/note-scroll'
import { useNoteSync } from '../../composables/notes/note-sync'
import { notify } from '../../composables/notify'
import { useReducedMotion } from '../../composables/reduced-motion'
import { noteOffset, serializeNote } from '../../utils/notes/note-document'
import { selectedAttachment } from '../../utils/notes/note-editing'
import {
  NoteSelectionEnter,
  fileDropCursor,
  noteSizeLimit,
  uploadPlaceholders,
} from '../../utils/notes/note-extensions'
import { insertDivider, insertTask, type LineOptions } from '../../utils/notes/note-lines'
import { animateSection } from '../../utils/notes/section-motion'
import { destroyWidget, mountWidget } from '../../utils/vue-widget'
import NoteRenderer from './NoteRenderer.vue'
import NoteSection from './NoteSection.vue'
import NoteUploadPlaceholder from './NoteUploadPlaceholder.vue'
import NoteUploadStatus from './NoteUploadStatus.vue'

const props = defineProps<
  NoteFileProps & {
    content: string
    scrollKey?: string
    placeholder?: string
    canPersist?: () => boolean
    readOnly: boolean
    send?: (offset: number) => void
    canSend?: boolean
  }
>()
const emit = defineEmits<{
  /** New text, and the text of the owner that it was made from. */
  change: [content: string, base: string]
  flush: []
}>()
const { t } = useI18n()

const input = useTemplateRef<{ editor?: Editor }>('input')
/** The editor from its mount until Tiptap destroys it. */
function editor() {
  const current = input.value?.editor
  return current?.isDestroyed ? undefined : current
}
// The editor owns its document, so its initial value is fixed; the sync brings later ones in.
const initial = props.content
const sync = useNoteSync(
  editor,
  () => props.content,
  (content, base) => emit('change', content, base),
)
/** Bumped when the document changes, so `shown` reads a word the keyboard still composes. */
const revision = ref(0)
function changed() {
  revision.value++
  sync.changed()
}
/** The text the editor shows: a composition lives in the document before its owner has it. */
const shown = computed(() => {
  void revision.value
  const current = editor()
  return current?.view.composing ? serializeNote(current.getJSON()) : props.content
})
// A phone's keyboard may still be composing the last word when the editor is left. This runs
// before Tiptap destroys the editor.
onBeforeUnmount(sync.publish)
function blurred() {
  sync.publish()
  emit('flush')
}
const files = useNoteFiles(editor, props)
const { attachments, upload } = files
const clipboard = useNotePaste(editor, files, props)
if (props.scrollKey !== undefined)
  useNoteScroll(
    computed(() => editor()?.view.dom),
    () => props.scrollKey ?? '',
    () => props.canPersist?.() !== false,
  )
// Tiptap reads `editable` only when it is created.
watch(
  () => props.readOnly,
  (readOnly) => {
    if (readOnly) {
      clipboard.closeChoice()
      upload.value?.controller.abort()
    }
    editor()?.setEditable(!readOnly, false)
  },
)

/** Whether it can take focus: Tiptap makes the editor first and puts it in the page by `create`. */
const ready = ref(false)
const reducedMotion = useReducedMotion()
function listen({ editor }: EditorEvents['beforeCreate']) {
  editor.on('create', () => {
    ready.value = true
  })
  editor.on('beforeTransaction', (event) => {
    const { transaction, nextState } = event
    // A filtered transaction leaves the document as it was.
    if (!transaction.docChanged || nextState.doc === transaction.before) return
    if (props.send && !reducedMotion.value) animateSection(event)
    files.map(transaction)
  })
}

const { appContext } = getCurrentInstance()!
const extensions = [
  NoteSelectionEnter,
  noteSizeLimit(() => notify.error(t('panels.note.tooLong'))),
  fileDropCursor(files.accepts),
  uploadPlaceholders(
    () => (upload.value?.uploading ? upload.value : undefined),
    (names) => mountWidget(h(NoteUploadPlaceholder, { files: names }), appContext),
    destroyWidget,
  ),
]

/** The buttons of the section at `offset`, or of a note that is one section. */
function sectionActions(empty: boolean, offset?: () => number) {
  return {
    empty,
    inline: !!offset,
    copy: () =>
      copyNote(props.content, attachments.value, offset?.(), editor()?.view.dom.ownerDocument),
    send: props.send ? () => props.send?.(offset?.() ?? 0) : undefined,
    canSend: () => !!props.canSend && !props.readOnly,
  }
}
const multiple = computed(() => sectionBreaks(shown.value).length > 0)
const single = computed(() => (multiple.value ? undefined : sectionActions(!shown.value.trim())))
const section: LineOptions['section'] = (position, empty) =>
  Decoration.widget(
    position,
    (view, getPos) => {
      const offset = () => noteOffset(view.state.doc, getPos() ?? position)
      return mountWidget(h(NoteSection, sectionActions(empty, offset)), appContext)
    },
    { key: 'section:' + empty, side: -1, stopEvent: () => true, destroy: destroyWidget },
  )

function editLine(command: (current: Editor) => boolean) {
  const current = editor()
  if (current?.isEditable) command(current)
}
const menu = computed<DropdownMenuItem[]>(() => {
  const items: DropdownMenuItem[] = []
  if (multiple.value && props.content.replaceAll(divider, '').trim())
    items.push({
      label: t(props.send ? 'terminal.composer.copyAll' : 'panels.note.copyAll'),
      icon: 'i-lucide-copy',
      onSelect: () =>
        copyNote(props.content, attachments.value, undefined, editor()?.view.dom.ownerDocument),
    })
  if (!props.readOnly)
    items.push(
      {
        label: t('panels.note.insertTask'),
        icon: 'i-lucide-list-checks',
        onSelect: () => editLine(insertTask),
      },
      {
        label: t('panels.note.divider'),
        icon: 'i-lucide-separator-horizontal',
        onSelect: () => editLine(insertDivider),
      },
    )
  return items
})

/** The attachment whose chip was pressed. */
const pressedAttachment = (event: Event) =>
  (event.target as Element)
    .closest?.('[data-note-attachment]')
    ?.getAttribute('data-note-attachment')
// Keyboard users select a chip, as with Shift+Arrow, and press Enter to preview it.
function previewSelected(view: EditorView, event: KeyboardEvent) {
  if (event.key !== 'Enter' || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey)
    return false
  const id = selectedAttachment(view.state)
  return !!id && files.preview(id)
}

/**
 * Browsers report a moved caret in a later task, and ProseMirror reads it only then. A key that
 * comes first would act where the caret was, so have it read now.
 */
function readCaret(view: EditorView) {
  if (!view.composing) view.dom.ownerDocument.dispatchEvent(new Event('selectionchange'))
  return false
}

/** What undo and redo act on; a read-only note offers neither. */
const history = computed(() => (props.readOnly ? undefined : editor()?.state))
defineExpose({
  ready,
  single,
  menu,
  /** Where the caret is in the stored text. */
  offset() {
    const state = editor()?.state
    return state ? noteOffset(state.doc, state.selection.head) : 0
  },
  publish: sync.publish,
  expectClear: sync.expectClear,
  chooseFiles: files.choose,
  pending: computed(() => !!upload.value),
  focus: () => editor()?.commands.focus('end'),
  /**
   * Take focus where the caret last was, as returning to a window does. At once: Tiptap's own
   * command waits a frame, and would take focus back from a menu opened since.
   */
  resume: () => editor()?.view.focus(),
  element: () => editor()?.view.dom,
  canUndo: computed(() => !!history.value && undoDepth(history.value) > 0),
  canRedo: computed(() => !!history.value && redoDepth(history.value) > 0),
  undo: () => editor()?.commands.undo(),
  redo: () => editor()?.commands.redo(),
  paste: clipboard.pasteClipboard,
})
</script>

<template>
  <div class="note-editor-shell" @dragenter="files.dragOver" @dragover="files.dragOver">
    <NoteRenderer
      ref="input"
      :content="initial"
      :attachments="attachments"
      :section="section"
      :extensions="extensions"
      :editable="!readOnly"
      :placeholder="placeholder ?? t('panels.note.placeholder')"
      :ui="{
        root: 'h-full min-h-0',
        content: 'h-full min-h-0',
        base: 'note-editor-content h-full min-h-0 outline-none',
      }"
      :editor-props="{
        attributes: {
          'aria-label': t('panels.note.content'),
          role: 'textbox',
          'aria-multiline': 'true',
        },
        handleDOMEvents: {
          copy: (_view, event) => clipboard.copy(event),
          cut: (_view, event) => clipboard.copy(event, true),
          compositionstart: sync.composing,
          compositionupdate: sync.composing,
          compositionend: sync.compositionEnded,
          keydown: readCaret,
          // A chip keeps the caret and focus; clicking it previews the file.
          mousedown: (_view, event) => {
            if (!pressedAttachment(event)) return false
            event.preventDefault()
            return true
          },
          click: (_view, event) => {
            const id = pressedAttachment(event)
            if (!id) return false
            files.preview(id)
            return true
          },
        },
        handleKeyDown: previewSelected,
        handleDrop: (_view, event) => files.drop(event),
        handlePaste: (_view, event) => clipboard.paste(event.clipboardData),
      }"
      :on-before-create="listen"
      :on-blur="blurred"
      @update:model-value="changed"
    />
  </div>
  <NoteUploadStatus v-if="upload?.uploading" :upload="upload" />
</template>

<style scoped>
.note-editor-shell {
  position: relative;
  height: 100%;
  min-height: 0;
}
.note-editor :deep(.note-editor-content) {
  padding: 0.75rem 0.75rem;
  overflow: auto;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  overscroll-behavior: contain;
  font-family: var(--content-font-family);
  font-feature-settings: var(--content-font-features);
  font-size: inherit;
  line-height: inherit;
}
.note-editor :deep(.note-fading) {
  position: absolute;
  inset: 0;
  pointer-events: none;
  overflow: hidden;
}
.note-editor :deep(.is-editor-empty:first-child::before) {
  content: attr(data-placeholder);
  float: left;
  height: 0;
  pointer-events: none;
  color: var(--ui-text-dimmed);
}
.note-editor :deep(.is-empty:has(.note-upload-placeholder)::before) {
  content: none;
}
</style>
