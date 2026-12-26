<script setup lang="ts">
import { useTemplateRef } from 'vue'
import { useElementSize } from '@vueuse/core'

// A dialog's body whose height eases to that of what it shows, instead of jumping as that changes.
// It clips what is taller meanwhile, so the padding goes inside, where focus rings have room.
const content = useTemplateRef('content')
const { height } = useElementSize(content, undefined, { box: 'border-box' })
</script>

<template>
  <div class="eased-height" :style="height ? { height: `${height}px` } : undefined">
    <div ref="content"><slot /></div>
  </div>
</template>

<style scoped>
.eased-height {
  overflow: clip;
  transition: height var(--duration) ease-out;
}
</style>
