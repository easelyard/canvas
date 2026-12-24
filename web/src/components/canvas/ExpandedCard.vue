<script setup lang="ts">
import type { CanvasNode } from '../../api/types'
import { useCanvasScene } from '../../composables/canvas/scene/scene'
import AssetNode from '../files/AssetNode.vue'
import NoteNode from '../notes/NoteNode.vue'
import TerminalNode from '../terminal/TerminalNode.vue'

defineProps<{ node: CanvasNode; source: string }>()
const { graph } = useCanvasScene()
</script>

<template>
  <TerminalNode
    v-if="node.type === 'terminal'"
    :id="node.id"
    :data="{ ...graph.terminalData(node, source), focus: true }"
  />
  <NoteNode
    v-else-if="node.type === 'note'"
    :id="node.id"
    :data="graph.noteData(node, true, source)"
  />
  <AssetNode v-else :id="node.id" :data="graph.assetData(node, true, source)" />
</template>
