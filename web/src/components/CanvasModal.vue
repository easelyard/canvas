<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { useForwardPropsEmits } from 'reka-ui'
import UModal, {
  type ModalProps,
  type ModalEmits,
  type ModalSlots,
} from '@nuxt/ui/components/Modal.vue'
import { focusOrigins, rememberOrigins, standingOrigin } from '../composables/focus-origins'
import { registerNotificationSurface } from '../composables/notifications/notification-surface'

defineOptions({ inheritAttrs: false })
const props = defineProps<ModalProps>()
const emit = defineEmits<ModalEmits>()
const slots = defineSlots<ModalSlots & { actions?: () => unknown }>()
const forwarded = useForwardPropsEmits(props, emit)
const uncontrolledOpen = ref(!!props.defaultOpen)
const element = shallowRef<HTMLElement>()
const open = computed(() => forwarded.value.open ?? uncontrolledOpen.value)
/** Where focus was as the dialog opened. */
let origins: HTMLElement[] = []
const content = computed(() => ({
  ...props.content,
  onOpenAutoFocus(event: Event) {
    if (event.target instanceof HTMLElement) {
      element.value = event.target
      origins = focusOrigins()
      rememberOrigins(event.target, origins)
    }
    props.content?.onOpenAutoFocus?.(event)
  },
  onCloseAutoFocus(event: Event) {
    const dialog = element.value
    element.value = undefined
    props.content?.onCloseAutoFocus?.(event)
    if (event.defaultPrevented) return
    const focused = document.activeElement
    // Focus placed on purpose while the dialog closed, such as on a new terminal, stays there.
    const taken =
      focused instanceof HTMLElement &&
      focused !== document.body &&
      focused.isConnected &&
      !dialog?.contains(focused)
    const origin = taken ? undefined : standingOrigin(origins)
    if (!taken && !origin) return
    event.preventDefault()
    origin?.focus({ preventScroll: true })
  },
}))

// Put notifications inside the active dialog's native focus/ARIA boundary.
watch(
  [element, open],
  ([node, active], _previous, cleanup) => {
    if (node && active) cleanup(registerNotificationSurface(node))
  },
  { flush: 'sync' },
)
</script>

<template>
  <UModal
    v-bind="{ ...forwarded, ...$attrs }"
    :content="content"
    @update:open="uncontrolledOpen = $event"
  >
    <template v-if="slots.default" #default="scope"><slot v-bind="scope" /></template>
    <template v-if="slots.content" #content="scope">
      <slot name="content" v-bind="scope" />
    </template>
    <template v-if="slots.header" #header="scope"><slot name="header" v-bind="scope" /></template>
    <template v-if="slots.title" #title><slot name="title" /></template>
    <template v-if="slots.description" #description><slot name="description" /></template>
    <template v-if="slots.actions" #actions><slot name="actions" /></template>
    <template v-if="slots.close" #close="scope"><slot name="close" v-bind="scope" /></template>
    <template v-if="slots.body" #body="scope"><slot name="body" v-bind="scope" /></template>
    <template v-if="slots.footer" #footer="scope"><slot name="footer" v-bind="scope" /></template>
  </UModal>
</template>

<!-- Unscoped: the content and the overlay are the library's elements. -->
<style>
/* The unobstructed dialog frame: visual viewport minus window controls and safe areas.
   --dialog-safe-top can grow, e.g. while Settings previews the display cutout. */
.canvas-modal-content {
  --dialog-top: calc(var(--mobile-top, 0px) + var(--window-controls-height));
  --dialog-height: calc(
    var(--mobile-height, var(--ui-viewport-height)) - var(--window-controls-height)
  );
  --dialog-frame-top: calc(var(--dialog-top) + var(--dialog-safe-top, var(--mobile-safe-top, 0px)));
  --dialog-frame-height: calc(
    var(--dialog-height) - var(--dialog-safe-top, var(--mobile-safe-top, 0px)) -
      var(--mobile-safe-bottom, 0px)
  );
  --dialog-frame-width: calc(
    var(--mobile-width, var(--ui-viewport-width)) - var(--ui-safe-left) - var(--ui-safe-right)
  );
  --dialog-center-x: calc(
    var(--mobile-left, 0px) + var(--ui-safe-left) + var(--dialog-frame-width) / 2
  );
  --dialog-center-y: calc(var(--dialog-frame-top) + var(--dialog-frame-height) / 2);
}
.canvas-modal-overlay {
  top: var(--window-controls-height);
}
</style>
