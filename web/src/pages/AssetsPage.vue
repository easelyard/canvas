<script setup lang="ts">
import AssetTimeline from '../components/files/AssetTimeline.vue'

defineProps<{
  /** Each request reveals the row, including another visit to the same Asset. */
  focus?: { assetId: string }
}>()
</script>

<template>
  <AssetTimeline :focus="focus" />
</template>
