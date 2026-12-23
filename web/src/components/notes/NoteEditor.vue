<script setup lang="ts">
import { blobUrl } from '../../../../shared/blob-url'
import {
  computed,
  onBeforeUnmount,
  ref,
  shallowRef,
  watch,
  getCurrentInstance,
  h,
  render,
  type VNode,
} from 'vue'
import { useFileDialog } from '@vueuse/core'
import { useI18n } from 'vue-i18n'
import type { DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue'
import NoteRenderer from './NoteRenderer.vue'
import { Extension, type Editor, type EditorEvents } from '@tiptap/core'
import { dropCursor } from '@tiptap/pm/dropcursor'
import { Decoration, type EditorView } from '@tiptap/pm/view'
import { Plugin } from '@tiptap/pm/state'
import { closeHistory, isHistoryTransaction } from '@tiptap/pm/history'
import { useReducedMotion } from '../../composables/reduced-motion'
import { Slice } from '@tiptap/pm/model'
import {
  divider,
  sectionBreaks,
  splitRules,
  withoutSection,
  type sectionAt,
} from '../../../../shared/sections'
import { captureRichPaste } from '../../utils/terminal/rich-paste'
import { previewRichPaste } from '../../composables/terminal/rich-paste-dialog'
import { apiContext } from '../../api/api'
import { hasFileTransfer, readFileTransfer } from '../../utils/browser-file-input'
import { readClipboard } from '../../utils/clipboard-read'
import { clipboardHtml } from '../../utils/clipboard-formats'
import { presentDownload, reportDownloadError } from '../../composables/files/downloads'
import {
  NOTE_LIMIT,
  noteLeaf,
  noteDocument,
  noteOffset,
  notePosition,
  serializeNote,
} from '../../utils/notes/note-document'
import { type LineOptions, insertDivider, insertTask } from '../../utils/notes/note-lines'
import {
  NoteSelectionEnter,
  mapNoteRange,
  noteRange,
  replaceNoteDocument,
  replaceNoteRange,
  selectedAttachment,
  uploadPlaceholder,
  type NoteRange,
} from '../../utils/notes/note-editing'
import {
  noteUpload,
  uploadNoteAttachment,
  pasteNoteAttachments,
  pasteRichNote,
  type NoteInsertion,
  type NoteOwner,
} from '../../composables/notes/note-uploads'
import {
  clipboardText,
  noteClipboard,
  readNoteClipboard,
  reusedNoteClipboard,
  NOTE_CLIPBOARD_TYPE,
} from '../../utils/notes/note-clipboard'
import { beginCopyFeedback } from '../../composables/copy-feedback'
import { notify } from '../../composables/notify'
import type { Attachment } from '../../api/types'
import NoteSection from './NoteSection.vue'
import { useUploadTarget } from '../../composables/notes/upload-target'
import { copyNote } from '../../composables/notes/copy-note'
import NoteUploadPlaceholder from './NoteUploadPlaceholder.vue'
import UploadProgress from '../UploadProgress.vue'
import { useNoteScroll } from '../../composables/notes/note-scroll'

const props = defineProps<{
  content: string
  attachments: Attachment[]
  owner: NoteOwner
  scrollKey: string
  placeholder?: string
  holdKeyboard?: () => ((returned: boolean) => void) | undefined
  canPersist?: () => boolean
  readOnly: boolean
  send?: (offset: number) => void
  canSend?: boolean
  insertAttachment: (value: NoteInsertion) => void
}>()
const emit = defineEmits<{ change: [content: string]; flush: [] }>()
const { t } = useI18n()
const input = ref<{ editor?: Editor }>()
// The editor owns its document. Its initial value is fixed: echoing editor output
// back through v-model can replace the DOM under an active IME composition.
const initial = props.content
const scrollTarget = computed(() => input.value?.editor?.view.dom)
useNoteScroll(
  scrollTarget,
  () => props.scrollKey,
  () => props.canPersist?.() !== false,
)
const uploaded = shallowRef<Attachment[]>([])
const allAttachments = computed(() => [
  ...props.attachments,
  ...uploaded.value.filter(
    (attachment) => !props.attachments.some((item) => item.id === attachment.id),
  ),
])
const task = computed(() => noteUpload(props.owner))
const pending = computed(() => !!task.value)
const uploadName = computed(() =>
  task.value && task.value.fileCount > 1
    ? t('terminal.upload.files', { count: task.value.fileCount })
    : task.value?.name || '',
)
const uploadLabel = computed(() =>
  task.value?.total && task.value.transferred < task.value.total
    ? `${Math.floor((task.value.transferred / task.value.total) * 100)}%`
    : t('panels.file.adding'),
)
const attachmentTarget = (event: Event) =>
  (event.target as Element)
    .closest?.('[data-note-attachment]')
    ?.getAttribute('data-note-attachment')
function preview(id: string) {
  const attachment = allAttachments.value.find((item) => item.id === id)
  if (attachment)
    void presentDownload({ ...attachment, url: blobUrl(attachment) }).catch(reportDownloadError)
  return !!attachment
}
// Keyboard users select a capsule, as with Shift+Arrow, and press Enter to preview it.
function previewSelected(view: EditorView, event: KeyboardEvent) {
  if (event.key !== 'Enter' || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey)
    return false
  const id = selectedAttachment(view.state)
  return !!id && preview(id)
}
const reducedMotion = useReducedMotion()
// The editor commits synchronously. Fade out a noninteractive snapshot so undo and
// further typing always see the committed document, even during the transition.
function animateSection({ editor, transaction: tr }: EditorEvents['beforeTransaction']) {
  if (!props.send || reducedMotion.value) return
  const sent = tr.getMeta('composerSent')
  if (!sent && !isHistoryTransaction(tr)) return
  if (
    !sent &&
    tr.before.childCount === tr.doc.childCount &&
    tr.before.textContent &&
    tr.doc.textContent
  )
    return
  const source = editor.view.dom
  const growing = tr.doc.content.size > tr.before.content.size
  const ghost = source.cloneNode(true) as HTMLElement
  ghost.inert = true
  ghost.removeAttribute('role')
  ghost.removeAttribute('contenteditable')
  ghost.classList.add('note-fading')
  source.after(ghost)
  ghost.scrollTop = source.scrollTop
  ghost.animate(
    [
      { opacity: 1 },
      { opacity: 0, transform: growing ? 'translateY(0.25rem)' : 'translateY(-0.25rem)' },
    ],
    { duration: 140, easing: 'ease-out' },
  ).onfinish = () => ghost.remove()
  source.animate(
    [
      { opacity: 0, transform: growing ? 'translateY(-0.25rem)' : 'translateY(0.25rem)' },
      { opacity: 1 },
    ],
    { duration: 160, easing: 'ease-out' },
  )
}
// Pending ranges map before the view renders a transaction, so placeholders stay
// current. A filtered transaction leaves the state, and the ranges, unchanged.
function track(event: EditorEvents['beforeTransaction']) {
  const { transaction, nextState } = event
  if (!transaction.docChanged || nextState.doc === transaction.before) return
  animateSection(event)
  if (task.value && isUploadTarget()) mapNoteRange(task.value, transaction)
  if (selection) mapNoteRange(selection.range, transaction)
}
// A plain plugin, not Tiptap's addDecorations: that builds in state.apply, before the ranges map.
const appContext = getCurrentInstance()!.appContext
function widget(node: VNode) {
  const host = document.createElement('div')
  node.appContext = appContext
  render(node, host)
  const dom = host.firstElementChild as HTMLElement
  disposals.set(dom, () => render(null, host))
  return dom
}
const disposals = new WeakMap<globalThis.Node, () => void>()
function destroy(dom: globalThis.Node) {
  disposals.get(dom)?.()
  disposals.delete(dom)
}
const uploadPlaceholders = Extension.create({
  name: 'noteUploadPlaceholders',
  onBeforeCreate() {
    this.editor.on('beforeTransaction', track)
  },
  addProseMirrorPlugins() {
    const placeholder = (files: readonly string[]) => widget(h(NoteUploadPlaceholder, { files }))
    return [
      new Plugin({
        props: {
          decorations: (state) =>
            uploadPlaceholder(
              state.doc,
              task.value?.uploading ? task.value : undefined,
              placeholder,
              destroy,
            ),
        },
      }),
    ]
  },
})
const sizeLimit = Extension.create({
  name: 'noteSizeLimit',
  addProseMirrorPlugins: () => [
    new Plugin({
      filterTransaction(transaction) {
        if (!transaction.docChanged || serializeNote(transaction.doc.toJSON()).length <= NOTE_LIMIT)
          return true
        queueMicrotask(() => fail('panels.note.tooLong'))
        return false
      },
    }),
  ],
})
const fileDropCursor = Extension.create({
  name: 'noteFileDropCursor',
  addProseMirrorPlugins: () => [
    dropCursor({ color: 'var(--ui-primary)', width: 2, class: 'note-file-dropcursor' }),
  ],
  extendNodeSchema: () => ({
    disableDropCursor: (_view: EditorView, _position: unknown, event: DragEvent) =>
      props.readOnly || pending.value || !hasFileTransfer(event.dataTransfer),
  }),
})
// Contents this editor produced recently; a delayed copy of one is an echo, not a peer edit.
const produced: string[] = []
// The last content both the editor and its owner agreed on.
let synced = props.content
function emitContent(content: string) {
  produced.push(content)
  if (produced.length > 32) produced.shift()
  synced = content
  emit('change', content)
}
function changed() {
  const current = editor()
  // A composition is one edit: neither save nor publish its intermediate preedit.
  if (props.readOnly || !current || current.isDestroyed || current.view.composing) return
  const content = serializeNote(current.getJSON())
  if (content !== props.content) emitContent(content)
}
// A local send is acknowledged through the same stream as peer edits. Only its
// exact clear belongs to this editor's history.
let clearing: { before: string; after: string } | undefined
function expectClear(section?: ReturnType<typeof sectionAt>) {
  clearing = section
    ? { before: props.content, after: withoutSection(props.content, section) }
    : undefined
}
function synchronize() {
  const current = editor(),
    content = props.content
  // Applying a peer edit replaces the DOM; never do so under an active composition.
  if (!current || current.isDestroyed || current.view.composing) return
  const local = serializeNote(current.getJSON())
  const sent = clearing?.before === local && clearing.after === content
  clearing = undefined
  if (content === local) {
    produced.length = 0
    synced = content
    return
  }
  if (!sent && produced.includes(content)) return
  const tr = replaceNoteDocument(current.state, content).setMeta('preventUpdate', true)
  if (sent) {
    current.view.dispatch(closeHistory(tr).setMeta('composerSent', true))
    current.view.dispatch(closeHistory(current.state.tr))
  } else current.view.dispatch(tr.setMeta('addToHistory', false))
  synced = content
}
watch(() => props.content, synchronize)
// ProseMirror finishes a composition shortly after compositionend. A composition
// that changed nothing yields to a peer edit received meanwhile.
function compositionEnded() {
  setTimeout(() => {
    const current = editor()
    if (!current || current.isDestroyed || current.view.composing) return
    if (serializeNote(current.getJSON()) === synced) synchronize()
    else changed()
  }, 30)
  return false
}
function fail(key: string) {
  notify.error(t(key))
}
function editor() {
  return input.value?.editor
}
/** Whether it can take focus: Tiptap makes the editor first and puts it in the page by `create`. */
const ready = ref(false)
watch(editor, (current) => current?.on('create', () => (ready.value = true)))
// Tiptap reads `editable` only when it is created.
watch(
  () => props.readOnly,
  (readOnly) => {
    if (readOnly) {
      dismissPreview?.()
      task.value?.controller.abort()
    }
    editor()?.setEditable(!readOnly, false)
  },
)
function insert(value: NoteInsertion) {
  const current = editor()
  if (!current || current.isDestroyed) return false
  uploaded.value = [...uploaded.value, ...value.attachments]
  const tr = replaceNoteRange(current.state, value)
  closeHistory(tr)
  current.view.dispatch(tr)
  current.view.dispatch(closeHistory(current.state.tr))
  return true
}
const isUploadTarget = useUploadTarget(props.owner, insert)
// Placeholders are decorations; an empty transaction redraws them.
watch(task, () => {
  const current = editor()
  if (current && !current.isDestroyed) current.view.dispatch(current.state.tr)
})
function upload(files: File[], range?: NoteRange) {
  if (props.readOnly) return
  if (pending.value) {
    fail('panels.file.uploadBusy')
    return
  }
  if (!files.length || files.length !== 1) {
    fail('panels.file.singleOnly')
    return
  }
  const file = files[0]!,
    current = editor()
  if (file.webkitRelativePath) {
    fail('terminal.upload.foldersUnsupported')
    return
  }
  if (!current) return
  void uploadNoteAttachment(
    props.owner,
    range ?? noteRange(current.state),
    file,
    props.insertAttachment,
  )
}
function copy(event: ClipboardEvent, cut = false) {
  const current = editor(),
    data = event.clipboardData
  if (!current || !data || current.state.selection.empty || (cut && props.readOnly)) return false
  const { from, to } = current.state.selection
  const content = current.state.doc.textBetween(from, to, '\n', noteLeaf)
  try {
    const note = noteClipboard(content, allAttachments.value, apiContext())
    data.setData('text/plain', clipboardText(note))
    if (content.includes(divider) || note.parts.some((part) => typeof part !== 'string'))
      data.setData(
        'text/html',
        clipboardHtml(clipboardText(note), { [NOTE_CLIPBOARD_TYPE]: JSON.stringify(note) }),
      )
    event.preventDefault()
    const removed = cut && current.commands.deleteSelection()
    beginCopyFeedback()(removed ? 'cut' : 'copied')
  } catch (error) {
    event.preventDefault()
    reportDownloadError(error)
  }
  return true
}
let dismissPreview: (() => void) | undefined
function paste(event: Pick<ClipboardEvent, 'clipboardData' | 'preventDefault'>) {
  const data = event.clipboardData
  const note = readNoteClipboard(data)
  if (note !== undefined) {
    event.preventDefault()
    const current = editor()
    if (!note || !current) {
      fail('fileTransfer.failed')
      return true
    }
    if (props.readOnly) return true
    if (pending.value) {
      fail('panels.file.uploadBusy')
      return true
    }
    const range = noteRange(current.state)
    const length = note.parts.reduce(
      (size, part) => size + (typeof part === 'string' ? part.length : 38),
      0,
    )
    if (
      serializeNote(current.state.doc.toJSON()).length - range.replaced.length + length >
      NOTE_LIMIT
    ) {
      fail('panels.note.tooLong')
      return true
    }
    const reused = reusedNoteClipboard(note, apiContext().base, allAttachments.value)
    if (reused) insert({ ...reused, ...range })
    else
      void pasteNoteAttachments(
        props.owner,
        range,
        note,
        allAttachments.value,
        props.insertAttachment,
      )
    return true
  }
  const current = editor()
  if (!data || !current || props.readOnly) return false
  const text = data.getData('text/plain').replace(/\r\n?/g, '\n')
  const model =
    captureRichPaste(data, true) ??
    (!hasFileTransfer(data) && text.includes('---') && splitRules(text) !== text
      ? { plain: [text], markdown: [text], attachments: [] }
      : undefined)
  if (model) {
    event.preventDefault()
    if (pending.value) {
      fail('panels.file.uploadBusy')
      return true
    }
    const context = apiContext(),
      owner = props.owner,
      range = noteRange(current.state)
    const finish = props.holdKeyboard?.()
    dismissPreview = previewRichPaste(
      model,
      context.signal,
      (value) => {
        if (
          current.isDestroyed ||
          props.readOnly ||
          owner.key !== props.owner.key ||
          context.signal.aborted
        )
          return
        if (value.files.length) void pasteRichNote(owner, range, value, props.insertAttachment)
        else insert({ ...range, content: value.preview, attachments: [] })
      },
      () => {
        dismissPreview = undefined
        finish?.(true)
        if (!current.isDestroyed) current.commands.focus()
      },
      NOTE_LIMIT - props.content.length + range.replaced.length,
    )
    return true
  }
  if (!hasFileTransfer(data)) {
    if (!text) return false
    event.preventDefault()
    const content = current.schema.nodeFromJSON(noteDocument(text)).content
    const tr = current.state.tr
      .replaceSelection(Slice.maxOpen(content))
      .scrollIntoView()
      .setMeta('paste', true)
      .setMeta('uiEvent', 'paste')
    current.view.dispatch(closeHistory(tr))
    current.view.dispatch(closeHistory(current.state.tr))
    return true
  }
  event.preventDefault()
  const incoming = readFileTransfer(data)
  if (incoming.error)
    fail(
      incoming.error === 'folders'
        ? 'terminal.upload.foldersUnsupported'
        : 'panels.file.unreadableTransfer',
    )
  else void upload(incoming.files)
  return true
}
const fileDialog = useFileDialog({ multiple: false, reset: true })
let selection:
  { context: ReturnType<typeof apiContext>; owner: string; range: NoteRange } | undefined
function chooseFiles() {
  const current = editor()
  if (props.readOnly || !current) return
  // A mobile keyboard owner keeps its open intent across the native picker.
  pickerReturned = props.holdKeyboard?.()
  selection = { context: apiContext(), owner: props.owner.key, range: noteRange(current.state) }
  fileDialog.open()
}
let pickerReturned: ((returned: boolean) => void) | undefined
function pickerFinished() {
  const finish = pickerReturned
  pickerReturned = undefined
  finish?.(true)
}
fileDialog.onChange((files) => {
  // `open()` resets a previous selection with a null change before the picker shows.
  if (files === null) return
  pickerFinished()
  if (!files?.length) return
  const target = selection
  selection = undefined
  if (target && !target.context.signal.aborted && target.owner === props.owner.key)
    void upload([...files], target.range)
})
fileDialog.onCancel(() => {
  pickerFinished()
  selection = undefined
})
function dragOver(event: DragEvent) {
  if (!hasFileTransfer(event.dataTransfer)) return
  event.preventDefault()
  event.stopPropagation()
  if (event.dataTransfer)
    event.dataTransfer.dropEffect = props.readOnly || pending.value ? 'none' : 'copy'
}
function drop(event: DragEvent) {
  if (!hasFileTransfer(event.dataTransfer)) return false
  event.preventDefault()
  event.stopPropagation()
  const incoming = readFileTransfer(event.dataTransfer)
  if (incoming.error)
    fail(
      incoming.error === 'folders'
        ? 'terminal.upload.foldersUnsupported'
        : 'panels.file.unreadableTransfer',
    )
  else {
    const current = editor()
    if (current) {
      const position =
        current.view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos ??
        current.state.doc.content.size - 1
      const offset = noteOffset(current.state.doc, position)
      void upload(incoming.files, { offset, end: offset, replaced: '' })
    }
  }
  return true
}
watch(
  () => props.owner.key,
  () => {
    selection = undefined
    uploaded.value = []
  },
)
onBeforeUnmount(() => {
  dismissPreview?.()
})
// The editor is not reactive. Each transaction refreshes the toolbar history controls.
const revision = ref(0)
const canUndo = computed(() => !props.readOnly && revision.value >= 0 && !!editor()?.can().undo())
const canRedo = computed(() => !props.readOnly && revision.value >= 0 && !!editor()?.can().redo())
async function pasteClipboard() {
  if (props.readOnly) return
  try {
    const data = await readClipboard()
    paste({ clipboardData: data, preventDefault: () => {} })
  } catch {
    fail('panels.note.pasteFailed')
  }
}
function offset() {
  const state = editor()?.state
  return state ? noteOffset(state.doc, state.selection.head) : 0
}
function onTransaction() {
  revision.value++
}
function actions(empty: boolean, offset?: () => number) {
  return {
    empty,
    inline: !!offset,
    copy: () => copyNote(props.content, allAttachments.value, offset?.()),
    send: props.send ? () => props.send?.(offset?.() ?? 0) : undefined,
    canSend: () => !!props.canSend && !props.readOnly,
  }
}
const multiple = computed(() => sectionBreaks(props.content).length > 0)
const single = computed(() => (multiple.value ? undefined : actions(!props.content.trim())))
const section: LineOptions['section'] = (position, empty) =>
  Decoration.widget(
    position,
    (view, getPos) =>
      widget(
        h(
          NoteSection,
          actions(empty, () => noteOffset(view.state.doc, getPos() ?? position)),
        ),
      ),
    { key: 'section:' + empty, side: -1, stopEvent: () => true, destroy },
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
      onSelect: () => copyNote(props.content, allAttachments.value),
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
defineExpose({
  ready,
  single,
  menu,
  offset,
  expectClear,
  chooseFiles,
  pending,
  focus: (at?: number) => {
    const current = editor()
    if (current)
      current.commands.focus(at === undefined ? 'end' : notePosition(current.state.doc, at))
  },
  /** Takes focus where the caret last was, as returning to a window does. */
  // At once: Tiptap's own command waits a frame, and would take focus back from a menu opened since.
  resume: () => editor()?.view.focus(),
  element: () => editor()?.view.dom,
  canUndo,
  canRedo,
  undo: () => editor()?.commands.undo(),
  redo: () => editor()?.commands.redo(),
  paste: pasteClipboard,
})
</script>

<template>
  <div class="note-editor-shell" @dragenter="dragOver" @dragover="dragOver">
    <NoteRenderer
      ref="input"
      :content="initial"
      :attachments="allAttachments"
      :section="section"
      :extensions="[uploadPlaceholders, sizeLimit, NoteSelectionEnter, fileDropCursor]"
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
          copy: (_view, event) => copy(event),
          cut: (_view, event) => copy(event, true),
          compositionend: compositionEnded,
          // A capsule keeps the caret and focus; clicking it previews the file.
          mousedown: (_view, event) => {
            if (!attachmentTarget(event)) return false
            event.preventDefault()
            return true
          },
          click: (_view, event) => {
            const id = attachmentTarget(event)
            if (!id) return false
            preview(id)
            return true
          },
        },
        handleKeyDown: previewSelected,
        handleDrop: (_view, event) => drop(event),
        handlePaste: (_view, event) => paste(event),
      }"
      :on-blur="() => emit('flush')"
      :on-transaction="onTransaction"
      @update:model-value="changed"
    />
  </div>
  <UploadProgress
    v-if="task?.uploading"
    class="note-upload-status"
    :name="uploadName"
    :status="uploadLabel"
    :transferred="task.transferred"
    :total="task.total"
    active
    @cancel="task.controller.abort()"
  />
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
.note-upload-status {
  position: absolute;
  left: 0.5rem;
  right: 0.5rem;
  bottom: 0.5rem;
}
</style>
