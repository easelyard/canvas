<script setup lang="ts">
import { computed } from 'vue'
import { placeLabel, type WindowPlace } from '../../composables/workspace/window-place'
import { useCanvasScene } from '../../composables/canvas/scene/scene'
import PlaceLink from '../PlaceLink.vue'

// Where an Asset belongs; an open terminal is a link that goes to it.
const props = defineProps<{ place: WindowPlace }>()
const scene = useCanvasScene()
const label = computed(() => placeLabel(scene.reveal, props.place))
</script>

<template>
  <PlaceLink v-bind="label" />
</template>
