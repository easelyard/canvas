<script setup lang="ts">
import { useTemplateRef } from 'vue'
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import UIcon from '@nuxt/ui/components/Icon.vue'
import CardContent from '../canvas/CardContent.vue'
import { useRetainedFrame } from '../../composables/files/retained-frame'
import type { CapturedApp } from '../../composables/terminal/capture'

// The app a window's program serves, over its terminal. The frame stays when it is not shown.
const { trusted, app, showing, mobile } = defineProps<{
  app: CapturedApp
  showing: boolean
  /** Without the user's trust the app is not loaded, and shows a prompt for it. */
  trusted: boolean
  mobile: boolean
  readOnly: boolean
  disabled: boolean
}>()
const emit = defineEmits<{ trust: [] }>()
const { t } = useI18n()
const content = useTemplateRef<InstanceType<typeof CardContent>>('content')
const prompt = useTemplateRef<InstanceType<typeof CardContent>>('prompt')
const trustButton = useTemplateRef<{ $el?: HTMLElement }>('trustButton')
const host = useTemplateRef<HTMLElement>('host')
useRetainedFrame(host, () =>
  trusted
    ? {
        key: `capture:${app.id}`,
        src: app.url,
        attributes: {
          class: 'capture-frame',
          title: app.title,
          sandbox: 'allow-scripts allow-forms allow-same-origin allow-downloads allow-popups',
          referrerpolicy: 'no-referrer',
          tabindex: !mobile && !content.value?.active ? '-1' : '0',
        },
      }
    : undefined,
)
function focus() {
  if (!showing) return
  if (trusted) {
    const frame = host.value?.querySelector<HTMLIFrameElement>('iframe')
    if (frame) return frame.focus({ preventScroll: true })
    return content.value?.focus()
  }
  const button = trustButton.value?.$el
  if (button) return button.focus({ preventScroll: true })
  prompt.value?.focus()
}
defineExpose({ focus })
</script>

<template>
  <!-- It takes its first click on CardContent's layer, as any frame does. -->
  <CardContent
    v-show="showing && trusted"
    ref="content"
    class="capture-body"
    layer
    :label="app.title"
    :read-only="readOnly"
    :disabled="disabled"
  >
    <div ref="host" class="capture-host" />
  </CardContent>
  <CardContent
    v-if="showing && !trusted"
    ref="prompt"
    class="capture-trust-prompt"
    :tabindex="null"
    :disabled="readOnly || disabled"
  >
    <UIcon name="i-lucide-globe" class="size-8" />
    <span>{{ app.title }}</span>
    <UButton
      v-if="!readOnly"
      ref="trustButton"
      color="neutral"
      variant="outline"
      @click="emit('trust')"
    >
      {{ t('terminal.capture.trust') }}
    </UButton>
  </CardContent>
</template>

<style scoped>
.capture-body {
  position: absolute;
  z-index: 5;
  inset: 0;
  background: var(--paper);
}
.capture-host,
.capture-body :deep(.capture-frame) {
  display: block;
  width: 100%;
  height: 100%;
  border: 0;
}
.capture-trust-prompt {
  position: absolute;
  inset: 0;
  z-index: 6;
  background: var(--surface);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 1rem;
  color: var(--ui-text-muted);
}
</style>
