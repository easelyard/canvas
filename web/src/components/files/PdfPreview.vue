<script setup lang="ts">
import { ref } from 'vue'
import { useRetainedFrame } from '../../composables/files/retained-frame'

// A PDF in the browser's own viewer. The frame outlives this component and its ticket's renewals,
// so the reader keeps the page they are on.
const props = defineProps<{
  url: string
  title: string
  frameKey: string
  tabindex?: 0 | -1
}>()
const host = ref<HTMLElement>()
useRetainedFrame(host, () => ({
  key: `pdf:${props.frameKey}`,
  src: props.url,
  attributes: {
    class: 'file-preview',
    title: props.title,
    referrerpolicy: 'no-referrer',
    tabindex: String(props.tabindex ?? 0),
  },
}))
</script>

<template>
  <div ref="host" class="pdf-preview" />
</template>

<style scoped>
.pdf-preview {
  flex: 1;
  width: 100%;
  min-height: 0;
}
.pdf-preview :deep(.file-preview) {
  display: block;
  border: 0;
  width: 100%;
  height: 100%;
  background: var(--paper);
  color-scheme: light;
}
</style>
