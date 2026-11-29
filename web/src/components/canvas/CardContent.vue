<script setup lang="ts">
import { ref, watchEffect } from 'vue'
import { useI18n } from 'vue-i18n'
import { useCardContentFocus } from '../../composables/canvas/card-content-focus'
import { useMobileLayout } from '../../composables/mobile-layout'

// The body of a card: where its content lives, scrolls and takes input. Every card follows one rule,
// which the canvas reads from this element alone (`.card-content`, `data-content-active`, the
// layer): the canvas keeps the wheel and the keys until the user picks the content, by a click
// inside or Enter on it, and the content keeps them until focus leaves. Content whose every click
// does something (a list, a frame, a document) is picked through a layer over it, so the picking
// click only picks; on a touch layout a tap acts at once, so there is no layer. Header controls
// never pick content.
//
// The terminal's own surface is the one exception: its wheel goes to the program it runs, which
// the canvas decides separately.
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
  }>(),
  { tabindex: 0, tag: 'div' },
)
const active = defineModel<boolean>('active', { default: false })
const { t } = useI18n()
const body = ref<HTMLElement>()
const content = useCardContentFocus(body, () => props.readOnly)
const touch = useMobileLayout()
watchEffect(() => (active.value = content.active.value))
defineExpose({ focus: content.focus, element: body })
</script>

<template>
  <component
    :is="tag"
    ref="body"
    v-bind="$attrs"
    class="card-content nodrag nopan nowheel"
    :class="{
      relative: layer,
      'outline-primary/25 -outline-offset-3 focus-visible:outline-3': tabindex === 0 && !readOnly,
    }"
    :data-content-active="content.active.value"
    :tabindex="readOnly ? -1 : (tabindex ?? undefined)"
    :aria-label="label"
    :inert="readOnly || disabled || undefined"
    :aria-hidden="readOnly || undefined"
    @pointerdown.capture="content.pointerDown"
    @pointerdown.stop
    @mousedown.stop
    @dblclick.stop
  >
    <slot :active="content.active.value" />
    <div
      v-if="layer && !touch && !readOnly && !content.active.value"
      class="card-content-activate outline-primary/25 -outline-offset-3 focus-visible:outline-3"
      role="button"
      tabindex="0"
      :aria-label="t('common.openCard', { name: label })"
      @click.stop="content.focus"
      @keydown.enter.stop.prevent="content.focus"
      @keydown.space.stop.prevent="content.focus"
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
