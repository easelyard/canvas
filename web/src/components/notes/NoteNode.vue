<script setup lang="ts">
import AutomationBanner from '../workspace/AutomationBanner.vue'
import { useAutomationEdit } from '../../composables/workspace/automation'
import { vCardControl } from '../../composables/canvas/card-control'
import UButton from '@nuxt/ui/components/Button.vue'
import UInput from '@nuxt/ui/components/Input.vue'
import UPopover from '@nuxt/ui/components/Popover.vue'
import { useI18n } from 'vue-i18n'
import { computed, h, nextTick, ref, watch, useTemplateRef } from 'vue'
import { useCanvasScene } from '../../composables/canvas/scene/scene'
import { NodeResizer } from '@vue-flow/node-resizer'
import type { DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue'
import type { NoteData, NotePatch } from '../../api/types'
import CardLayoutControls from '../canvas/CardLayoutControls.vue'
import { useLayoutCard } from '../../composables/canvas/layout-editing'
import { noteProgress } from '../../utils/notes/note-document'
import ContentZoom from '../canvas/ContentZoom.vue'
import CardHeader from '../canvas/CardHeader.vue'
import CardHeaderActions from '../canvas/CardHeaderActions.vue'
import { contentZoomMenu } from '../../composables/canvas/content-zoom-menu'
import { useContentZoom } from '../../composables/canvas/content-zoom'
import CardPreview from '../canvas/CardPreview.vue'
import SaveStatus from '../SaveStatus.vue'
import EditorActions from './EditorActions.vue'
import { noteColor } from '../../utils/status'
import { useCardSurface } from '../../composables/canvas/card-surface'
import CardContent from '../canvas/CardContent.vue'
import { useCardActivation, useCardActive } from '../../composables/canvas/card-activation'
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
const { edits, graph, cards, layout, focus } = useCanvasScene()
const agentEdit = useAutomationEdit('note', () => props.id)
const held = computed(() => !!agentEdit.value?.active)
const layoutRoot = ref<HTMLElement>()
const { editing } = useLayoutCard(layoutRoot)
const zoom = useContentZoom(() => props.data.zoomKey)
const mobilePreview = computed(() => !!props.data.mobile && !props.data.focus)
const noteEditor = ref<InstanceType<typeof NoteEditor>>()
const owner = computed(() => noteOwner(props.id))
const insertAttachment = computed(() => edits.noteAttachment(props.id))
// Whether the note's content holds focus, as its CardContent body reports it.
const cardActive = useCardActive(layoutRoot)
const menu = computed<DropdownMenuItem[]>(() => [
  ...(props.data.focus ? contentZoomMenu(zoom) : []),
  ...(noteEditor.value?.menu ?? []),
  {
    label: t('panels.note.rename'),
    disabled: held.value,
    icon: 'i-lucide-pencil',
    onSelect: () => {
      void rename()
    },
  },
  {
    label: t('common.settings'),
    icon: 'i-lucide-settings',
    onSelect: () => cards.cardAction('settings', props.id),
  },
])
const colors = ['yellow', 'blue', 'green', 'pink', 'neutral'] as const
const title = ref(props.data.title)
const content = ref(props.data.content)
const progress = computed(() => noteProgress(content.value))
const editingTitle = ref(false)
const noteReady = computed(
  () => !mobilePreview.value && !editing.value && !editingTitle.value && !!noteEditor.value?.ready,
)
// A press anywhere on the note makes it active: its editor takes focus where it last was.
useCardActivation(layoutRoot, {
  card: { kind: 'note', id: props.id },
  surface: () => (props.data.focus ? 'maximized' : 'canvas'),
  ready: noteReady,
  requests: focus.requests,
  activate: () => {
    if (noteReady.value) noteEditor.value?.resume()
  },
})
const titleField = ref<{ inputRef: HTMLInputElement | null }>()
const titleInput = computed(() => titleField.value?.inputRef)
const colorTrigger = useTemplateRef('colorTrigger')
// Below the header's start, so the open picker never covers the title.
const { open: colorOpen, surface: colorSurface } = useCardSurface({
  trigger: colorTrigger,
  mobile: () => !!props.data.mobile,
  content: { side: 'bottom', align: 'start', sideOffset: 6 },
})
const color = computed(() => (colors.includes(props.data.color) ? props.data.color : 'yellow'))
// Pending fields are merged above remote snapshots by the parent. Fields edited
// in another browser can therefore update here without replacing a local draft.
watch(
  () => props.data.title,
  (value) => {
    title.value = value
  },
)
watch(
  () => props.data.content,
  (value) => {
    content.value = value
  },
)
function emitChange(patch: NotePatch) {
  if (!held.value) edits.editNote(props.id, patch)
}
function flush() {
  void edits.flushNotes(props.data.canvasId)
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
function setColor(value: (typeof colors)[number]) {
  emitChange({ color: value })
  colorOpen.value = false
  flush()
}
</script>

<template>
  <NodeResizer
    v-if="!data.mobile && !data.focus"
    :node-id="id"
    :min-width="240"
    :min-height="160"
    :max-width="4000"
    :max-height="3000"
    @resize-start="(event) => layout.resizeStart(id, event.params)"
    @resize-end="
      (event) =>
        layout.resizeEnd(
          id,
          event.params.width,
          event.params.height,
          event.params.x,
          event.params.y,
        )
    "
  />
  <article
    ref="layoutRoot"
    class="note-card"
    :class="{
      'mobile-card-preview': mobilePreview,
      'card-focused': data.focus,
      'card-active': cardActive,
    }"
    :data-note-id="id"
    :style="{ '--note-color': noteColor(color), '--content-zoom': data.focus ? zoom / 100 : 1 }"
  >
    <CardHeader
      class="note-header drag-handle"
      :progress="progress"
      :split="!!data.focus && !!data.mobile"
      :edge="!!data.focus && !!data.mobile"
      :inert="mobilePreview || undefined"
      :aria-hidden="mobilePreview || undefined"
    >
      <UPopover v-bind="colorSurface" :ui="{ content: 'p-1' }">
        <UButton
          ref="colorTrigger"
          v-card-control
          :disabled="held"
          color="neutral"
          variant="ghost"
          :size="data.mobile && data.focus ? 'xl' : 'md'"
          square
          class="note-color-trigger"
          :class="data.mobile && data.focus && 'touch-target'"
          :active="colorOpen"
          active-color="primary"
          active-variant="soft"
          :title="t('panels.note.color')"
          :aria-label="t('panels.note.color')"
          @click.stop
        >
          <span class="grid size-5 place-items-center">
            <span
              class="note-color-dot size-2.5 rounded-full ring ring-scene"
              :style="{ background: noteColor(color) }"
            />
          </span>
        </UButton>
        <template #content>
          <div
            class="flex items-center gap-0.5"
            role="group"
            :aria-label="t('panels.note.color')"
            @pointerdown.stop
          >
            <UButton
              v-for="item in colors"
              :key="item"
              color="neutral"
              variant="ghost"
              active-variant="soft"
              :size="data.mobile ? 'xl' : 'md'"
              square
              :class="data.mobile && 'touch-target'"
              :active="color === item"
              :aria-label="t(`panels.note.colors.${item}`)"
              :title="t(`panels.note.colors.${item}`)"
              :aria-pressed="color === item"
              @click="setColor(item)"
            >
              <span class="size-3.5 rounded-full" :style="{ background: noteColor(item) }" />
            </UButton>
          </div>
        </template>
      </UPopover>
      <UInput
        v-if="editingTitle && !held"
        ref="titleField"
        v-model="title"
        v-card-control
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
        @update:model-value="emitChange({ title })"
        @blur="finishTitle"
        @keydown.enter.stop.prevent="titleInput?.blur()"
        @keydown.esc="escapeTitle"
      />
      <span v-else class="note-title" :title="title || t('panels.note.name')" @dblclick="rename">
        {{ title || t('panels.note.name') }}
      </span>
      <SaveStatus v-if="!data.mobile" :owner="owner.key" size="xs" />
      <template #actions>
        <CardHeaderActions
          class="note-actions"
          :items="menu"
          :expanded="!!data.focus"
          removable
          :mobile="!!data.mobile && !!data.focus"
          :shortcuts="data.focus ? ['zoom'] : []"
          canvases
          :remove-label="t('panels.note.remove')"
          @canvases="cards.cardAction('canvases', id)"
          @toggle="cards.cardAction(data.focus ? 'unfocus' : 'focus', id)"
          @remove="cards.cardAction('remove', id)"
        >
          <template #zoom>
            <ContentZoom v-model="zoom" :mobile="data.mobile" :label="t('common.contentZoom')" />
          </template>
        </CardHeaderActions>
      </template>
    </CardHeader>
    <!-- The editor holds focus itself, so the body needs no tab stop of its own. -->
    <CardContent class="note-content" :tabindex="null" :read-only="mobilePreview">
      <AutomationBanner v-if="agentEdit" :edit="agentEdit" :read-only="mobilePreview" />
      <NoteEditor
        ref="noteEditor"
        :content="content"
        :attachments="data.attachments || []"
        :owner="owner"
        :scroll-key="data.scrollKey"
        :can-persist="() => graph.persists(data)"
        :read-only="mobilePreview || held"
        :insert-attachment="insertAttachment"
        @change="
          (value: string) => {
            content = value
            emitChange({ content: value })
          }
        "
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
    <CardPreview
      v-if="mobilePreview && !editing"
      :label="t('common.openCard', { name: title || t('panels.note.name') })"
      @open="cards.cardAction('focus', id)"
    />
  </article>
  <CardLayoutControls
    :id="id"
    :label="title || t('panels.note.name')"
    :kind="'note'"
    :width="data.width"
    :height="data.height"
  />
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
