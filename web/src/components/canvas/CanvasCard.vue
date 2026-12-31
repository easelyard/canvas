<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useTemplateRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { NodeResizer, type OnResizeStart } from '@xyflow/vue'
import { useCanvasScene } from '../../composables/canvas/scene/scene'
import { minimumCardSize } from '../../composables/canvas/scene/layout'
import { useLayoutCard } from '../../composables/canvas/layout-editing'
import { useCardActive, type CardKind } from '../../composables/canvas/card-focus'
import type { CardProgress } from '../../utils/canvas/progress-fill'
import { isSystemCanvas } from '../../../../shared/system-canvases'
import CardElsewhere from './CardElsewhere.vue'
import CardHeader from './CardHeader.vue'
import CardHeaderActions, { type CardActions } from './CardHeaderActions.vue'
import CardLayoutControls from './CardLayoutControls.vue'
import CardPreview from './CardPreview.vue'

// The shell of every card, on the canvas, maximized over it or in picture-in-picture: its frame and active state, its
// header with maximize and remove, its resize edges and layout handles, and the preview a touch
// layout shows until a tap opens it. A card gives its header's content and shortcuts, its body, and
// how that body takes focus.
defineOptions({ inheritAttrs: false })
const { data, id, kind, preview, ready, focusContent, actions } = defineProps<{
  id: string
  kind: CardKind
  data: { canvasId: string; mobile?: boolean; focus?: boolean }
  /** The card's name, for its layout handles and its preview. */
  label: string
  /** What its layout handles draw, when not its kind. */
  layoutKind?: 'app'
  headerClass: string
  actions: CardActions
  progress?: CardProgress
  /** Shown read-only until a tap opens it. */
  preview: boolean
  /** Whether the content can take focus now. */
  ready: boolean
  focusContent: () => void
  /** Without resize edges: the card's size is not this canvas's to change. */
  fixed?: boolean
  /** Its resize edges refuse a drag for now. */
  unresizable?: boolean
}>()
const emit = defineEmits<{ resizeStart: []; resizeEnd: []; previewOpen: [] }>()
const { t } = useI18n()
const { cards, focus, layout, pip, workspace } = useCanvasScene()

const root = useTemplateRef<HTMLElement>('root')
const previewButton = useTemplateRef<InstanceType<typeof CardPreview>>('previewButton')
const { editing } = layout
if (!data.focus) useLayoutCard(root)
const active = useCardActive(root)
const inPip = computed(() => data.focus && pip.holds(id))
const placeholder = computed(() => !data.focus && pip.holds(id))
const surface = computed(() => (inPip.value ? 'pip' : data.focus ? 'maximized' : 'canvas'))
const removeLabel = computed(() =>
  isSystemCanvas(data.canvasId)
    ? undefined
    : t('common.removeFromCanvas', { name: workspace.canvasName(data.canvasId) }),
)
function toggle() {
  if (inPip.value) void pip.returnToCanvas()
  else if (data.focus) void focus.restore()
  else cards.maximize(id)
}
const touchMaximized = computed(() => !!data.focus && !!data.mobile)

let withdraw: (() => void) | undefined
onMounted(() => {
  withdraw = focus.register({
    kind: kind,
    id: id,
    get surface() {
      return surface.value
    },
    root: root.value!,
    ready: () => !placeholder.value && (data.focus || !editing.value) && (preview || ready),
    focus: () => (preview ? previewButton.value?.focus() : focusContent()),
  })
})
onBeforeUnmount(() => withdraw?.())

// A canvas can hold many cards whose header actions are hidden until hovered or focused: a card
// with heavy ones mounts them on first use and keeps them.
const actionsUsed = ref(false)
const actionsMounted = computed(
  () =>
    !actions.lazy ||
    actionsUsed.value ||
    active.value ||
    !!data.focus ||
    (focus.request.value?.card.id === id && !!focus.request.value.control),
)

const minimum = computed(() => minimumCardSize(kind))
function resizeStart({ params }: OnResizeStart) {
  layout.resizeStart(id, params)
  emit('resizeStart')
}
function resizeEnd() {
  layout.resizeEnd()
  emit('resizeEnd')
}
</script>

<template>
  <NodeResizer
    v-if="!data.mobile && !data.focus && !fixed && !placeholder"
    :should-resize="() => !unresizable"
    :handle-class-name="unresizable ? 'resize-refused' : undefined"
    :line-class-name="unresizable ? 'resize-refused' : undefined"
    :min-width="minimum.width"
    :min-height="minimum.height"
    :max-width="4000"
    :max-height="3000"
    @resize-start="resizeStart"
    @resize-end="resizeEnd"
  />
  <article
    ref="root"
    v-bind="$attrs"
    class="canvas-card"
    :class="{
      'card-active': active,
      'card-focused': data.focus,
      'mobile-card-preview': preview && !placeholder,
    }"
    @pointerenter.once="actionsUsed = true"
    @focusin.once="actionsUsed = true"
  >
    <CardHeader
      class="drag-handle"
      :class="headerClass"
      :progress="progress"
      :split="touchMaximized"
      :edge="touchMaximized"
      :inert="preview || undefined"
      :aria-hidden="preview || undefined"
    >
      <div v-if="placeholder" class="contents" inert><slot name="header" /></div>
      <slot v-else name="header" />
      <template v-if="!preview && !placeholder" #actions>
        <CardHeaderActions
          v-if="actionsMounted"
          v-bind="actions"
          :expanded="!!data.focus"
          :mobile="touchMaximized"
          :pip="pip.supported && !inPip"
          :remove="removeLabel"
          @canvases="cards.canvases(data.canvasId, id)"
          @detach="pip.open(data.canvasId, id)"
          @toggle="toggle"
          @remove="cards.remove(data.canvasId, id)"
        >
          <template v-for="key in actions.shortcuts" :key="key" #[key]>
            <slot :name="key" />
          </template>
        </CardHeaderActions>
        <!-- Reserve the same md buttons and gaps before the first use. -->
        <span
          v-else
          aria-hidden="true"
          class="shrink-0"
          :style="{
            width: `calc((2rem + 0.25rem) * ${(actions.shortcuts?.length ?? 0) + (removeLabel ? 3 : 2)} - 0.25rem)`,
          }"
        />
      </template>
    </CardHeader>
    <CardElsewhere v-if="placeholder" local @reclaim="pip.close()" />
    <slot v-else />
    <CardPreview
      v-if="preview && !editing && !placeholder"
      ref="previewButton"
      :label="t('common.openCard', { name: label })"
      @open="kind === 'terminal' ? emit('previewOpen') : cards.maximize(id)"
    />
  </article>
  <CardLayoutControls
    v-if="!data.focus"
    :id="id"
    :label="label"
    :kind="layoutKind ?? kind"
    :unresizable="unresizable"
  />
</template>

<!-- Unscoped: each kind of card styles its frame and header further. -->
<style>
.canvas-card {
  /* Nuxt UI semantic color: every primary control inside a card follows the card. */
  --ui-primary: var(--program-color, var(--note-color, var(--ui-text-muted)));
  --card-radius: calc(var(--ui-radius) * 2);
  --card-frame: var(--ui-border-accented);
  --card-frame-style: solid;
  position: relative;
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  overflow: clip;
  /* The frame is painted above the content by ::after, so its 1px width is kept as padding. */
  padding: 1px;
  border: 0;
  border-radius: var(--card-radius);
  background: var(--surface);
  box-shadow: var(--card-shadow);
  cursor: auto;
}
/* The frame sits above every child so a child painting past the rounded clip (Windows
   compositing has dropped the clip for an absolutely positioned alert strip) cannot hide it. */
.canvas-card::after {
  content: '';
  position: absolute;
  inset: 0;
  z-index: 25;
  border: 1px var(--card-frame-style) var(--card-frame);
  border-radius: inherit;
  pointer-events: none;
}
.card-focused {
  container-type: inline-size;
}
.canvas-card > .card-header {
  height: var(--card-header-height);
  padding: 0 0.5rem;
  gap: 0.5rem;
  border-bottom: 1px solid var(--ui-border-accented);
  cursor: grab;
}
.canvas-card > .card-header:active {
  cursor: grabbing;
}
.canvas-card.card-focused > .card-header {
  cursor: default;
}
.mobile-card-preview {
  touch-action: none;
}
.mobile-card-preview > :not(.card-preview-button) {
  pointer-events: none;
  user-select: none;
}
/* Invisible resize grips sit above card content; corners keep diagonal priority. */
.vue-flow__resize-control.line {
  z-index: 21;
  border: 0;
  background: transparent;
}
.vue-flow__resize-control.line:is(.left, .right) {
  width: var(--card-resize-hit, 8px);
  top: 8px;
  height: calc(100% - 16px);
}
.vue-flow__resize-control.line:is(.top, .bottom) {
  height: var(--card-resize-hit, 8px);
  left: 8px;
  width: calc(100% - 16px);
}
.vue-flow__resize-control.handle {
  z-index: 22;
  width: 12px;
  height: 12px;
  border: 0;
  background: transparent;
  opacity: 0;
}
/* The library sets a resize cursor on each handle and line by its side. */
.vue-flow__resize-control.resize-refused {
  cursor: not-allowed !important;
}
</style>
