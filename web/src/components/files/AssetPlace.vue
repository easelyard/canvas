<script setup lang="ts">
import { computed } from 'vue'
import type { AssetPlace } from '../../composables/files/assets'
import { placeLabel } from '../../composables/workspace/window-place'
import { useCanvasScene } from '../../composables/canvas/scene/scene'
import PlaceLink from '../PlaceLink.vue'

// Where an Asset belongs; an open terminal is a link that goes to it.
const props = defineProps<{ place: AssetPlace }>()
const scene = useCanvasScene()
const label = computed(() => placeLabel(scene.reveal, props.place))
</script>

<template>
  <PlaceLink v-bind="label" />
</template>
