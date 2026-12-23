<script setup lang="ts">
import AutomationBanner from '../automation/AutomationBanner.vue'
import { useAutomationEdit } from '../../composables/automation/automation'
import { vCardControl } from '../../composables/canvas/card-control'
import UInput from '@nuxt/ui/components/Input.vue'
import { useI18n } from 'vue-i18n'
import { computed, h, nextTick, ref } from 'vue'
import { useCanvasScene } from '../../composables/canvas/scene/scene'
import type { DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue'
import type { NoteColor, NoteData } from '../../api/types'
import CanvasCard from '../canvas/CanvasCard.vue'
import { noteProgress } from '../../utils/notes/note-document'
import ContentZoom from '../canvas/ContentZoom.vue'
import { contentZoomMenu } from '../../composables/canvas/content-zoom-menu'
import { useContentZoom } from '../../composables/canvas/content-zoom'
import SaveStatus from '../SaveStatus.vue'
import EditorActions from './EditorActions.vue'
import NoteColorPicker from './NoteColorPicker.vue'
import { noteColor } from '../../utils/status'
import CardContent from '../canvas/CardContent.vue'
import { noteOwner } from '../../composables/notes/note-uploads'
import USkeleton from '@nuxt/ui/components/Skeleton.vue'
import { lazySurface } from '../../utils/lazy-surface'

// The editor loads with the note, showing a line of what it will hold rather than a blank body.
const NoteEditor = lazySurface(
  () => import('./NoteEditor.vue'),
  () =>
    h(
      'div',
      { class: 'flex h-full items-start p-4' },
      h(USkeleton, { class: 'skeleton-raised h-4 w-2/3' }),
    ),
)
const { t } = useI18n()

const props = defineProps<{ id: string; data: NoteData }>()
const { edits, graph, openSettings } = useCanvasScene()
const agentEdit = useAutomationEdit('note', () => props.id)
const held = computed(() => !!agentEdit.value?.active)
const zoom = useContentZoom(() => props.data.zoomKey)
const mobilePreview = computed(() => !!props.data.mobile && !props.data.focus)
const noteEditor = ref<InstanceType<typeof NoteEditor>>()
const owner = computed(() => noteOwner(props.id))
const insertAttachment = computed(() => edits.noteAttachment(props.id))
const menu = computed<DropdownMenuItem[]>(() => [
  ...(props.data.focus ? contentZoomMenu(zoom) : []),
  ...(noteEditor.value?.menu ?? []),
  {
    label: t('panels.note.rename'),
    disabled: held.value,
    icon: 'i-lucide-pencil',
    onSelect: () => void rename(),
  },
  {
    label: t('common.settings'),
    icon: 'i-lucide-settings',
    onSelect: openSettings,
  },
])
const name = computed(() => props.data.title || t('panels.note.name'))
const progress = computed(() => noteProgress(props.data.content))
const editingTitle = ref(false)
const titleField = ref<{ inputRef: HTMLInputElement | null }>()
const titleInput = computed(() => titleField.value?.inputRef)
function changeText(content: string, base: string) {
  if (!held.value) edits.editNoteText(props.id, content, base)
}
function flush() {
  void edits.flushNotes(props.data.canvasId)
}
function setTitle(title: string) {
  if (!held.value) edits.editNote(props.id, { title })
}
function finishTitle() {
  editingTitle.value = false
  flush()
}
async function rename() {
  if (held.value) return
  editingTitle.value = true
  await nextTick()
  titleInput.value?.focus()
  titleInput.value?.select()
}
function escapeTitle(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229 || props.data.focus) return
  event.preventDefault()
  event.stopPropagation()
  titleInput.value?.blur()
}
function setColor(color: NoteColor) {
  if (!held.value) edits.editNote(props.id, { color })
  flush()
}
</script>

<template>
  <CanvasCard
    :id="id"
    kind="note"
    :data="data"
    :label="name"
    class="note-card"
    header-class="note-header"
    :actions="{
      items: menu,
      shortcuts: data.focus ? ['zoom'] : [],
      canvases: true,
      removable: true,
      removeLabel: t('panels.note.remove'),
    }"
    :progress="progress"
    :preview="mobilePreview"
    :ready="!editingTitle && !held && !!noteEditor?.ready"
    :focus-content="() => noteEditor?.resume()"
    :data-note-id="id"
    :style="{
      '--note-color': noteColor(data.color),
      '--content-zoom': data.focus ? zoom / 100 : 1,
    }"
  >
    <template #header>
      <NoteColorPicker
        :color="data.color"
        :disabled="held"
        :mobile="data.mobile"
        :focused="data.focus"
        @pick="setColor"
      />
      <UInput
        v-if="editingTitle && !held"
        ref="titleField"
        v-card-control
        :model-value="data.title"
        variant="none"
        size="xs"
        class="note-title-input min-w-0 flex-1"
        :ui="{
          base: [
            'px-0 text-xs font-medium selection:bg-primary/30',
            data.mobile && 'px-1.5 text-base/5',
          ],
        }"
        :aria-label="t('panels.note.title')"
        maxlength="200"
        @update:model-value="setTitle"
        @blur="finishTitle"
        @keydown.enter.stop.prevent="titleInput?.blur()"
        @keydown.esc="escapeTitle"
      />
      <span v-else class="note-title" :title="name" @dblclick="rename">{{ name }}</span>
      <SaveStatus v-if="!data.mobile" :owner="owner.key" size="xs" />
    </template>
    <template #zoom>
      <ContentZoom v-model="zoom" :mobile="data.mobile" :label="t('common.contentZoom')" />
    </template>
    <!-- The editor holds focus itself, so the body needs no tab stop of its own. -->
    <CardContent class="note-content" :tabindex="null" :read-only="mobilePreview">
      <AutomationBanner v-if="agentEdit" :edit="agentEdit" :read-only="mobilePreview" />
      <NoteEditor
        ref="noteEditor"
        :content="data.content"
        :attachments="data.attachments || []"
        :owner="owner"
        :scroll-key="data.scrollKey"
        :can-persist="() => graph.persists(data)"
        :read-only="mobilePreview || held"
        :insert-attachment="insertAttachment"
        @change="changeText"
        @flush="flush"
      />
    </CardContent>
    <EditorActions
      v-if="!mobilePreview"
      class="note-editor-actions"
      :editor="noteEditor"
      :mobile="data.mobile"
      :read-only="held"
    >
      <SaveStatus v-if="data.mobile" :owner="owner.key" size="lg" />
    </EditorActions>
  </CanvasCard>
</template>

<style scoped>
@media (hover: hover) {
  .note-editor-actions {
    transition: opacity var(--duration) ease-out;
  }
  .note-card:not(:hover, .card-active, .card-focused) .note-editor-actions {
    opacity: 0;
  }
}
.note-content {
  position: relative;
  padding: 0;
  overflow: hidden;
  -webkit-tap-highlight-color: transparent;
}
.note-content:has(.note-file-dropcursor) {
  box-shadow: inset 0 0 0 2px var(--ui-primary);
}
</style>
