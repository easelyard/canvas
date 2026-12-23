<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import { useEventListener } from '@vueuse/core'
import { useI18n } from 'vue-i18n'
import { isSystemCanvas } from '../../../../shared/system-canvases'
import { useCanvasScene } from '../../composables/canvas/scene/scene'
import { hasFileTransfer } from '../../utils/browser-file-input'
import UIcon from '@nuxt/ui/components/Icon.vue'
import UploadProgress from '../UploadProgress.vue'

// Files dragged over the canvas, and the upload they became.
const { t } = useI18n()
const { surface, route, fileDrop } = useCanvasScene()
const { accepting, progress, error } = fileDrop
const dragging = ref(false)
const progressLabel = computed(() =>
  progress.value?.total && progress.value.transferred < progress.value.total
    ? `${Math.floor((progress.value.transferred / progress.value.total) * 100)}%`
    : t('assets.uploading'),
)
const ready = () => accepting.value && !progress.value
const blank = (target: EventTarget | null) =>
  target instanceof Element && !target.closest('.vue-flow__node,button,input,textarea')

// Observe before child editors stop bubbling, but never claim their drop.
function track(event: DragEvent) {
  if (hasFileTransfer(event.dataTransfer)) dragging.value = ready() && blank(event.target)
}
function over(event: DragEvent) {
  if (!hasFileTransfer(event.dataTransfer) || !blank(event.target)) return
  event.preventDefault()
  event.stopPropagation()
  if (event.dataTransfer) event.dataTransfer.dropEffect = ready() ? 'copy' : 'none'
}
function leave(event: DragEvent) {
  if (!(event.relatedTarget instanceof Node) || !surface.value?.contains(event.relatedTarget))
    clearDrag()
}
function clearDrag() {
  dragging.value = false
}
function drop(event: DragEvent) {
  if (
    !hasFileTransfer(event.dataTransfer) ||
    event.defaultPrevented ||
    (event.target instanceof Element && event.target.closest('.terminal-card,.note-editor-content'))
  )
    return
  event.preventDefault()
  event.stopPropagation()
  if (!accepting.value) return
  if (blank(event.target)) void fileDrop.drop(event)
  else error.value = t('panels.file.dropOnCanvas')
}
function preventNavigation(event: DragEvent) {
  if (!hasFileTransfer(event.dataTransfer) || event.defaultPrevented) return
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'none'
}
useEventListener(document, ['dragover', 'drop'], preventNavigation)
useEventListener(document, ['drop', 'dragend'], clearDrag, { capture: true })
useEventListener(window, 'blur', clearDrag)
useEventListener(surface, ['dragenter', 'dragover'], track, { capture: true })
useEventListener(surface, ['dragenter', 'dragover'], over)
useEventListener(surface, 'dragleave', leave)
useEventListener(surface, 'drop', drop)
// Editing the layout takes the canvas away from an upload, as leaving the workspace does.
onBeforeUnmount(fileDrop.cancel)
</script>

<template>
  <div class="canvas-file-drop-layer">
    <div v-if="dragging" class="canvas-file-drop-mask">
      <UIcon name="i-lucide-package-plus" class="size-6" />
      <span>
        {{ t(isSystemCanvas(route.canvasId.value) ? 'assets.addToAssets' : 'assets.addToCanvas') }}
      </span>
    </div>
    <UploadProgress
      v-if="progress || error"
      class="canvas-file-transfer"
      :name="progress?.name || ''"
      :status="error || progressLabel"
      :transferred="progress?.transferred"
      :total="progress?.total"
      :active="!!progress"
      :failed="!!error"
      @cancel="fileDrop.cancel"
    >
      <small v-if="progress && progress.canvasId !== route.canvasId.value">
        {{ t('panels.file.uploadingTo', { name: progress.canvasName }) }}
      </small>
    </UploadProgress>
  </div>
</template>

<style scoped>
.canvas-file-drop-layer {
  position: absolute;
  inset: 0;
  z-index: 7;
  pointer-events: none;
}
.canvas-file-drop-mask {
  position: absolute;
  inset: 0.75rem;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 0.75rem;
  border: 1px solid color-mix(in oklab, var(--ui-primary) 60%, transparent);
  border-radius: calc(var(--ui-radius) * 3);
  background: var(--scene-tint);
  color: var(--ui-primary);
  font-size: var(--text-base);
}
.canvas-file-transfer {
  position: absolute;
  left: 50%;
  bottom: 3.5rem;
  translate: -50% 0;
  width: min(21.25rem, calc(100% - 2rem));
  pointer-events: auto;
}
.canvas-file-transfer small {
  display: block;
  color: var(--ui-text-muted);
  font-size: var(--text-xs);
}
</style>
