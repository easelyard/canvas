<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { NodeResizer } from '@vue-flow/node-resizer'
import { useCanvasScene } from '../../composables/canvas/scene/scene'
import { minimumCardSize } from '../../composables/canvas/scene/layout'
import { useLayoutCard } from '../../composables/canvas/layout-editing'
import { useCardActive, type CardKind } from '../../composables/canvas/card-focus'
import type { CardProgress } from '../../utils/canvas/progress-fill'
import CardHeader from './CardHeader.vue'
import CardHeaderActions, { type CardActions } from './CardHeaderActions.vue'
import CardLayoutControls from './CardLayoutControls.vue'
import CardPreview from './CardPreview.vue'

// The shell of every card, on the canvas and maximized over it: its frame and active state, its
// header with maximize and remove, its resize edges and layout handles, and the preview a touch
// layout shows until a tap opens it. A card gives its header's content and shortcuts, its body, and
// how that body takes focus.
defineOptions({ inheritAttrs: false })
const props = defineProps<{
  id: string
  kind: CardKind
  data: { width: number; height: number; mobile?: boolean; focus?: boolean }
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
const emit = defineEmits<{ resizeStart: []; resizeEnd: [] }>()
const { t } = useI18n()
const { cards, focus, layout } = useCanvasScene()

const root = ref<HTMLElement>()
const previewButton = ref<InstanceType<typeof CardPreview>>()
const { editing } = useLayoutCard(root)
const active = useCardActive(root)
const surface = computed(() => (props.data.focus ? 'maximized' : 'canvas'))
const touchMaximized = computed(() => !!props.data.focus && !!props.data.mobile)

let withdraw: (() => void) | undefined
onMounted(() => {
  withdraw = focus.register({
    kind: props.kind,
    id: props.id,
    get surface() {
      return surface.value
    },
    root: root.value!,
    ready: () => !editing.value && (props.preview || props.ready),
    focus: () => (props.preview ? previewButton.value?.focus() : props.focusContent()),
  })
})
onBeforeUnmount(() => withdraw?.())

// A canvas can hold many cards whose header actions are hidden until hovered or focused: a card
// with heavy ones mounts them on first use and keeps them.
const actionsUsed = ref(false)
const actionsMounted = computed(
  () =>
    !props.actions.lazy ||
    actionsUsed.value ||
    active.value ||
    !!props.data.focus ||
    (focus.request.value?.card.id === props.id && !!focus.request.value.control),
)

const minimum = computed(() => minimumCardSize(props.kind))
type Resize = { params: { width: number; height: number; x: number; y: number } }
function resizeStart({ params }: Resize) {
  layout.resizeStart(props.id, params)
  emit('resizeStart')
}
function resizeEnd({ params: { width, height, x, y } }: Resize) {
  layout.resizeEnd(props.id, width, height, x, y)
  emit('resizeEnd')
}
</script>

<template>
  <NodeResizer
    v-if="!data.mobile && !data.focus && !fixed"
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
      'mobile-card-preview': preview,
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
      <slot name="header" />
      <template v-if="!preview" #actions>
        <CardHeaderActions
          v-if="actionsMounted"
          v-bind="actions"
          :expanded="!!data.focus"
          :mobile="touchMaximized"
          @canvases="cards.canvases(id)"
          @toggle="data.focus ? cards.restore() : cards.maximize(id)"
          @remove="cards.remove(id)"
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
            width: `calc((2rem + 0.25rem) * ${(actions.shortcuts?.length ?? 0) + (actions.removable ? 3 : 2)} - 0.25rem)`,
          }"
        />
      </template>
    </CardHeader>
    <slot />
    <CardPreview
      v-if="preview && !editing"
      ref="previewButton"
      :label="t('common.openCard', { name: label })"
      @open="cards.maximize(id)"
    />
  </article>
  <CardLayoutControls
    :id="id"
    :label="label"
    :kind="layoutKind ?? kind"
    :width="data.width"
    :height="data.height"
  />
</template>

<style>
/* The library sets a resize cursor on each handle and line by its side. */
.vue-flow__resize-control.resize-refused {
  cursor: not-allowed !important;
}
</style>
