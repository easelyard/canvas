<script setup lang="ts">
import AutomationBanner from '../automation/AutomationBanner.vue'
import { useAutomationEdit } from '../../composables/automation/automation'
import { vCardControl } from '../../composables/canvas/card-control'
import UInput from '@nuxt/ui/components/Input.vue'
import { useI18n } from 'vue-i18n'
import { computed, h, nextTick, ref, useTemplateRef } from 'vue'
import { useCanvasScene } from '../../composables/canvas/scene/scene'
import type { DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue'
import type { NoteColor, NoteData } from '../../api/types'
import CanvasCard from '../canvas/CanvasCard.vue'
import { noteProgress } from '../../utils/notes/note-document'
import ContentZoom from '../canvas/ContentZoom.vue'
import { copyIdItem } from '../../composables/copy-id'
import { useCardWindow } from '../../composables/document-focus'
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

const { id, data } = defineProps<{ id: string; data: NoteData }>()
const { edits, graph, openSettings } = useCanvasScene()
const { document } = useCardWindow()
const agentEdit = useAutomationEdit('note', () => id)
const held = computed(() => !!agentEdit.value?.active)
const zoom = useContentZoom(() => data.zoomKey)
const mobilePreview = computed(() => !!data.mobile && !data.focus)
const noteEditor = useTemplateRef<InstanceType<typeof NoteEditor>>('noteEditor')
const owner = computed(() => noteOwner(id))
const insertAttachment = computed(() => edits.noteAttachment(id))
const menu = computed<DropdownMenuItem[]>(() => [
  ...(data.focus ? contentZoomMenu(zoom) : []),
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
  copyIdItem(id, document),
])
const name = computed(() => data.title || t('panels.note.name'))
const progress = computed(() => noteProgress(data.content))
const editingTitle = ref(false)
const titleField = useTemplateRef<{ inputRef: HTMLInputElement | null }>('titleField')
const titleInput = computed(() => titleField.value?.inputRef)
function changeText(content: string, base: string) {
  if (!held.value) edits.editNoteText(id, content, base)
}
function flush() {
  void edits.flushNotes(data.canvasId)
}
function setTitle(title: string) {
  if (!held.value) edits.editNote(id, { title })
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
  if (event.isComposing || event.keyCode === 229 || data.focus) return
  event.preventDefault()
  event.stopPropagation()
  titleInput.value?.blur()
}
function setColor(color: NoteColor) {
  if (!held.value) edits.editNote(id, { color })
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
      <AutomationBanner v-if="agentEdit?.active" :edit="agentEdit" :read-only="mobilePreview" />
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

<!-- Unscoped: the card and its header are CanvasCard's elements. -->
<style>
.note-card {
  border-color: color-mix(in srgb, var(--note-color) 45%, var(--ui-border-accented));
  background: color-mix(in srgb, var(--note-color) 10%, var(--surface));
}
.note-card.card-active {
  border-color: color-mix(in srgb, var(--note-color) 60%, var(--ui-border-inverted));
}
.note-card .note-header {
  background: color-mix(in srgb, var(--note-color) 14%, var(--ui-bg-elevated));
  border-color: color-mix(in srgb, var(--note-color) 20%, var(--ui-border-accented));
}
.note-card.card-active .note-header {
  background: color-mix(in srgb, var(--note-color) 27%, var(--ui-bg-elevated));
}
</style>

<style scoped>
.note-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--text-xs);
  font-weight: 500;
  line-height: 1.5rem;
  user-select: none;
}
.card-active .note-title {
  color: var(--ui-text-highlighted);
}
.mobile-layout .note-title {
  font-size: var(--text-base);
}
.mobile-layout .card-focused .note-title {
  line-height: 2.75rem;
}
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
  flex: 1;
  min-height: 0;
  overflow: hidden;
  font-family: var(--content-font-family);
  font-feature-settings: var(--content-font-features);
  font-size: calc(var(--text-base) * var(--content-zoom, 1));
  line-height: 1.65;
  scrollbar-color: var(--control-edge) transparent;
  -webkit-tap-highlight-color: transparent;
}
.note-content:has(.note-file-dropcursor) {
  box-shadow: inset 0 0 0 2px var(--ui-primary);
}
</style>
