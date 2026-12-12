<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useEventListener, useFileDialog } from '@vueuse/core'
import { useI18n } from 'vue-i18n'
import { apiContext, apiRevision, requireCurrentApi } from '../../api/api'
import { hasFileTransfer } from '../../utils/browser-file-input'
import { readAssetSources, type AssetSource } from '../../utils/files/asset-sources'
import { uploadAsset } from '../../utils/files/asset-upload'
import { isSystemCanvas } from '../../../../shared/system-canvases'
import { assetLabel } from '../../composables/files/assets'
import { notify, toastAction } from '../../composables/notify'
import UIcon from '@nuxt/ui/components/Icon.vue'
import UploadProgress from '../UploadProgress.vue'

const props = defineProps<{
  canvasId?: string
  canvasName?: string
  /** Dropping files makes Assets only while that feature is on. */
  enabled: boolean
  getViewport: () => { x: number; y: number; zoom: number }
  /** Shows a new Asset that has no card here, as on Overview. */
  openAsset: (id: string) => void
}>()
const { t } = useI18n()
const marker = ref<HTMLElement>()
const dragging = ref(false)
const progress = ref<{
  name: string
  canvasId: string
  canvasName: string
  transferred: number
  total: number
}>()
const progressLabel = computed(() =>
  progress.value?.total && progress.value.transferred < progress.value.total
    ? `${Math.floor((progress.value.transferred / progress.value.total) * 100)}%`
    : t('assets.uploading'),
)
const error = ref('')
const host = computed(() => marker.value?.parentElement)
let current: AbortController | undefined
const blank = (target: EventTarget | null) =>
  target instanceof Element &&
  !target.closest(
    '.vue-flow__node,.vue-flow__minimap,.canvas-toolbar,.vue-flow__controls,button,input,textarea',
  )
// Observe before child editors stop bubbling, but never claim their drop.
const accepting = () => props.enabled && !!props.canvasId
function track(event: DragEvent) {
  if (hasFileTransfer(event.dataTransfer))
    dragging.value = accepting() && !current && blank(event.target)
}
function over(event: DragEvent) {
  if (!hasFileTransfer(event.dataTransfer) || !blank(event.target)) return
  event.preventDefault()
  event.stopPropagation()
  if (event.dataTransfer) event.dataTransfer.dropEffect = accepting() && !current ? 'copy' : 'none'
}
function clearDrag() {
  dragging.value = false
}
function preventNavigation(event: DragEvent) {
  if (!hasFileTransfer(event.dataTransfer) || event.defaultPrevented) return
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'none'
}
function leave(event: DragEvent) {
  if (!(event.relatedTarget instanceof Node) || !host.value?.contains(event.relatedTarget))
    dragging.value = false
}
function cancel() {
  current?.abort()
  current = undefined
  progress.value = undefined
  dragging.value = false
}
/** Why a selection could not be read: too many files, or files that could not be read whole. */
const readFailure = (reason: unknown) =>
  t(
    reason instanceof Error && reason.message === 'assets.tooMany'
      ? 'assets.tooMany'
      : 'assets.unreadable',
  )
function admission(connections: AssetSource[]) {
  if (!connections.length) return 'assets.empty'
  return current ? 'panels.file.uploadBusy' : undefined
}
type Target = {
  canvasId: string
  canvasName: string
  context: ReturnType<typeof apiContext>
  position: { x: number; y: number }
}
function targetAt(x: number, y: number): Target | undefined {
  if (!props.canvasId) return
  const viewport = props.getViewport()
  return {
    canvasId: props.canvasId,
    canvasName: props.canvasName || '',
    context: apiContext(),
    position: { x: (x - viewport.x) / viewport.zoom, y: (y - viewport.y) / viewport.zoom },
  }
}
async function drop(event: DragEvent) {
  if (
    !hasFileTransfer(event.dataTransfer) ||
    event.defaultPrevented ||
    (event.target instanceof Element && event.target.closest('.terminal-card,.note-editor-content'))
  )
    return
  event.preventDefault()
  event.stopPropagation()
  dragging.value = false
  if (!accepting() || !host.value) return
  if (!blank(event.target)) {
    error.value = t('panels.file.dropOnCanvas')
    return
  }
  const bounds = host.value.getBoundingClientRect(),
    target = targetAt(event.clientX - bounds.left, event.clientY - bounds.top)
  let connections: AssetSource[]
  try {
    connections = await readAssetSources(event.dataTransfer!)
  } catch (reason) {
    error.value = readFailure(reason)
    return
  }
  if (target) await upload(connections, target)
}
/** One Asset of everything dropped; a custom canvas also shows its card where it was dropped. */
async function upload(connections: AssetSource[], target: Target) {
  const rejected = admission(connections)
  if (rejected) {
    error.value = t(rejected)
    return
  }
  const request = (current = new AbortController())
  error.value = ''
  progress.value = {
    name: connections.length === 1 ? connections[0]!.path : t('assets.files', connections.length),
    canvasId: target.canvasId,
    canvasName: target.canvasName,
    transferred: 0,
    total: connections.reduce((sum, connection) => sum + connection.file.size, 0),
  }
  try {
    requireCurrentApi(target.context)
    const custom = !isSystemCanvas(target.canvasId)
    const asset = await uploadAsset(
      connections,
      custom
        ? {
            canvas: {
              canvasId: target.canvasId,
              x: Math.max(-1e7, Math.min(1e7, target.position.x)),
              y: Math.max(-1e7, Math.min(1e7, target.position.y)),
            },
          }
        : {},
      (value) => {
        if (current === request && progress.value) progress.value.transferred = value.transferred
      },
      request.signal,
      target.context,
    )
    if (asset && !custom)
      notify.success(t('assets.added'), {
        description: assetLabel(asset),
        actions: [
          { ...toastAction, label: t('common.open'), onClick: () => props.openAsset(asset.id) },
        ],
      })
  } catch (reason) {
    if (!request.signal.aborted && !target.context.signal.aborted)
      error.value = reason instanceof Error ? reason.message : t('panels.file.addFailed')
  } finally {
    if (current === request) {
      current = undefined
      progress.value = undefined
    }
  }
}
const fileDialog = useFileDialog({ multiple: true, reset: true })
let selection: Target | undefined
function chooseFiles() {
  if (!accepting() || !host.value) return
  if (current) {
    error.value = t('panels.file.uploadBusy')
    return
  }
  const bounds = host.value.getBoundingClientRect(),
    viewport = props.getViewport()
  selection = targetAt(
    bounds.width / 2 - 160 * viewport.zoom,
    bounds.height / 2 - 120 * viewport.zoom,
  )
  fileDialog.open()
}
fileDialog.onChange((files) => {
  if (!files?.length) return
  const target = selection
  selection = undefined
  if (!target || target.context.signal.aborted) return
  void readAssetSources([...files]).then(
    (connections) => upload(connections, target),
    (reason) => (error.value = readFailure(reason)),
  )
})
fileDialog.onCancel(() => {
  selection = undefined
})
defineExpose({ chooseFiles, uploading: computed(() => !!progress.value) })
watch(apiRevision, () => {
  cancel()
  selection = undefined
  error.value = ''
})
useEventListener(document, ['dragover', 'drop'], preventNavigation)
useEventListener(document, ['drop', 'dragend'], clearDrag, { capture: true })
useEventListener(window, 'blur', clearDrag)
useEventListener(host, ['dragenter', 'dragover'], track, { capture: true })
useEventListener(host, ['dragenter', 'dragover'], over)
useEventListener(host, 'dragleave', leave)
useEventListener(host, 'drop', drop)
onBeforeUnmount(cancel)
</script>

<template>
  <div ref="marker" class="canvas-file-drop-layer">
    <div v-if="dragging" class="canvas-file-drop-mask">
      <UIcon name="i-lucide-package-plus" class="size-6" />
      <span>
        {{
          t(
            props.canvasId && isSystemCanvas(props.canvasId)
              ? 'assets.addToAssets'
              : 'assets.addToCanvas',
          )
        }}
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
      @cancel="progress ? cancel() : (error = '')"
    >
      <small v-if="progress && progress.canvasId !== canvasId">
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
  inset: 12px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  border: 1px solid color-mix(in oklab, var(--ui-primary) 60%, transparent);
  border-radius: calc(var(--ui-radius) * 3);
  background: var(--scene-tint);
  color: var(--ui-primary);
  font-size: var(--text-base);
}
.canvas-file-transfer {
  position: absolute;
  left: 50%;
  bottom: 56px;
  translate: -50% 0;
  width: min(340px, calc(100% - 32px));
  pointer-events: auto;
}
.canvas-file-transfer small {
  display: block;
  color: var(--ui-text-muted);
  font-size: var(--text-2xs);
}
</style>
