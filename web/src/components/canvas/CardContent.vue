<script setup lang="ts">
import { computed, ref, watchEffect } from 'vue'
import { useI18n } from 'vue-i18n'
import { vCardControl } from '../../composables/canvas/card-control'
import { setWheelRule } from '../../composables/canvas/card-wheel'
import { useDocumentFocus } from '../../composables/document-focus'
import { useMobileLayout } from '../../composables/mobile-layout'

// The body of a card: where its content lives, scrolls and takes input. Every card follows one rule,
// which the canvas reads from this element alone (`.card-content`, `data-content-active`, the
// layer, a wheel rule): the canvas keeps the wheel and the keys until the user picks the content,
// by a click inside or Enter on it, and the content keeps them until focus leaves. Content whose
// every click does something (a list, a frame, a document) is picked through a layer over it, so
// the picking click only picks; on a touch layout a tap acts at once, so there is no layer. A press
// inside never drags the card or pans the canvas (v-card-control). A body whose wheel belongs
// elsewhere, as a terminal's belongs to the program it runs, says so by its own wheel rule.
defineOptions({ inheritAttrs: false })
const props = withDefaults(
  defineProps<{
    /** What the content is, for those who cannot see it. */
    label?: string
    /** A preview that only shows: never picked, not focusable, hidden from assistive technology. */
    readOnly?: boolean
    /** Content that cannot be used just now, such as while the layout is edited. */
    disabled?: boolean
    /** Take the first click on a layer instead of letting it act. */
    layer?: boolean
    /** The body's own tab stop: 0, -1 for focus by code only, or none when an editor inside holds focus. */
    tabindex?: 0 | -1 | null
    tag?: string
    /** Decides the wheel over the body in place of the rule above: true keeps it here. */
    wheel?: (event: WheelEvent) => boolean
  }>(),
  { tabindex: 0, tag: 'div' },
)
const active = defineModel<boolean>('active', { default: false })
const { t } = useI18n()
const body = ref<HTMLElement>()
const touch = useMobileLayout()
const { activeElement, windowFocused } = useDocumentFocus()
// Picked while focus is inside, past the layer. A native viewer (a frame) stays picked until focus
// moves elsewhere in this page: its own focus events do not reach this document.
const picked = computed(() => {
  const element = activeElement.value
  return (
    !props.readOnly &&
    (windowFocused.value || element instanceof HTMLIFrameElement) &&
    !!element &&
    !!body.value?.contains(element) &&
    !element.closest('.card-content-activate')
  )
})
watchEffect(() => (active.value = picked.value))
watchEffect(() => {
  if (body.value) setWheelRule(body.value, props.wheel)
})
function focus() {
  if (!props.readOnly) body.value?.focus({ preventScroll: true })
}
// A click inside picks the content, unless it lands on something that takes focus on its own.
function pointerDown(event: PointerEvent) {
  if (props.readOnly || event.button !== 0 || !(event.target instanceof Element)) return
  const native = event.target.closest(
    'a[href],button,input,textarea,select,[contenteditable],audio,video,iframe,[tabindex]',
  )
  if (
    native &&
    (native !== body.value || native.matches('input,textarea,select,[contenteditable]'))
  )
    return
  if (!body.value?.contains(document.activeElement)) focus()
}
defineExpose({ focus, element: body })
</script>

<template>
  <!-- Keys and wheel gestures inside content must not also move a node or zoom the canvas. -->
  <component
    :is="tag"
    ref="body"
    v-card-control
    v-bind="$attrs"
    class="card-content nowheel nokey"
    :class="{
      relative: layer,
      'outline-primary/25 -outline-offset-3 focus-visible:outline-3': tabindex === 0 && !readOnly,
    }"
    :data-content-active="picked"
    :tabindex="readOnly ? -1 : (tabindex ?? undefined)"
    :aria-label="label"
    :inert="readOnly || disabled || undefined"
    :aria-hidden="readOnly || undefined"
    @pointerdown.capture="pointerDown"
  >
    <slot :active="picked" />
    <div
      v-if="layer && !touch && !readOnly && !picked"
      class="card-content-activate outline-primary/25 -outline-offset-3 focus-visible:outline-3"
      role="button"
      tabindex="0"
      :aria-label="t('common.openCard', { name: label })"
      @click.stop="focus"
      @keydown.enter.stop.prevent="focus"
      @keydown.space.stop.prevent="focus"
    />
  </component>
</template>

<style scoped>
/* Over the content's visible box, whatever it scrolls to: the body is the positioned frame. */
.card-content-activate {
  position: absolute;
  inset: 0;
  z-index: 1;
  cursor: pointer;
}
</style>
