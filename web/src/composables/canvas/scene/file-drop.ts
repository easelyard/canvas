import { computed, nextTick, ref, watch } from 'vue'
import { useFileDialog } from '@vueuse/core'
import { useI18n } from 'vue-i18n'
import { apiContext, apiRevision, requireCurrentApi } from '../../../api/api.ts'
import { isSystemCanvas } from '../../../../../shared/system-canvases.ts'
import { readAssetSources, type AssetSource } from '../../../utils/files/asset-sources.ts'
import { uploadAsset } from '../../../utils/files/asset-upload.ts'
import { errorMessage, notify, toastAction } from '../../notify.ts'
import { cardRoot } from '../card-focus.ts'
import type { CanvasScene } from './scene.ts'

const LIMIT = 1e7
const withinCanvas = (value: number) => Math.max(-LIMIT, Math.min(LIMIT, value))

/**
 * Files dropped on the canvas or chosen from its menu become one Asset. A custom canvas shows its
 * card where they were dropped. An upload belongs to the canvas it was started on.
 */
export function useFileDrop(scene: CanvasScene) {
  const { t } = useI18n()
  /** The canvas shown, unless it is a custom one that no longer exists. */
  const canvasId = computed(() =>
    scene.custom.value ? scene.canvas.value?.id : scene.route.canvasId.value,
  )
  const accepting = computed(() => !!canvasId.value && scene.view.features.includes('assets'))
  const progress = ref<{
    name: string
    canvasId: string
    canvasName: string
    transferred: number
    total: number
  }>()
  const error = ref('')
  let current: AbortController | undefined

  /** The canvas shown now, at a point in the pixels of its surface. */
  function targetAt(id: string, x: number, y: number) {
    const viewport = scene.flow.getViewport()
    return {
      canvasId: id,
      canvasName: scene.name.value,
      context: apiContext(),
      x: withinCanvas((x - viewport.x) / viewport.zoom),
      y: withinCanvas((y - viewport.y) / viewport.zoom),
    }
  }
  type Target = ReturnType<typeof targetAt>

  async function add(files: DataTransfer | File[], target: Target) {
    let sources: AssetSource[]
    try {
      sources = await readAssetSources(files)
    } catch (reason) {
      error.value = errorMessage(reason)
      return
    }
    if (!sources.length) error.value = t('assets.empty')
    else if (progress.value) error.value = t('panels.file.uploadBusy')
    else await upload(sources, target)
  }
  async function upload(sources: AssetSource[], { canvasId, canvasName, context, x, y }: Target) {
    const request = (current = new AbortController())
    error.value = ''
    progress.value = {
      name: sources.length === 1 ? sources[0]!.path : t('assets.files', sources.length),
      canvasId,
      canvasName,
      transferred: 0,
      total: sources.reduce((sum, source) => sum + source.file.size, 0),
    }
    try {
      requireCurrentApi(context)
      const custom = !isSystemCanvas(canvasId)
      const asset = await uploadAsset(
        sources,
        custom ? { canvas: { canvasId, x, y } } : {},
        ({ transferred }) => {
          if (current === request && progress.value) progress.value.transferred = transferred
        },
        request.signal,
        context,
      )
      if (asset && custom) void bringForward(canvasId, asset.id).catch(notify.error)
      else if (asset)
        notify.success(t('assets.added'), {
          description: asset.name,
          actions: [
            {
              ...toastAction,
              label: t('common.open'),
              onClick: () => void scene.reveal.openAssetPage(asset.id),
            },
          ],
        })
    } catch (reason) {
      if (!request.signal.aborted && !context.signal.aborted)
        error.value = reason instanceof Error ? reason.message : t('panels.file.addFailed')
    } finally {
      if (current === request) {
        current = undefined
        progress.value = undefined
      }
    }
  }
  /** Show the new card in front of those it may lie under, unless the user is at work in one. */
  async function bringForward(canvasId: string, cardId: string) {
    await scene.workspace.sync()
    await nextTick()
    const { activeElement } = scene.focus
    if (scene.route.canvasId.value !== canvasId) return
    if (activeElement.value && cardRoot(activeElement.value)) return
    scene.graph.select(cardId)
  }
  /** Stop the upload, or dismiss what it failed with. */
  function cancel() {
    current?.abort()
    current = undefined
    progress.value = undefined
    error.value = ''
  }
  watch(apiRevision, cancel)

  /** Add what was dropped, where it was dropped. */
  async function drop({ dataTransfer, clientX, clientY }: DragEvent) {
    const bounds = scene.surface.value?.getBoundingClientRect()
    if (!dataTransfer || !bounds || !canvasId.value) return
    await add(dataTransfer, targetAt(canvasId.value, clientX - bounds.left, clientY - bounds.top))
  }

  const fileDialog = useFileDialog({ multiple: true, reset: true })
  let chosenFor: Target | undefined
  /** Choose files for the middle of the view. */
  function chooseFiles() {
    const bounds = scene.surface.value?.getBoundingClientRect()
    if (!accepting.value || !bounds) return
    if (progress.value) {
      error.value = t('panels.file.uploadBusy')
      return
    }
    const { zoom } = scene.flow.getViewport()
    chosenFor = targetAt(
      canvasId.value!,
      bounds.width / 2 - 160 * zoom,
      bounds.height / 2 - 120 * zoom,
    )
    fileDialog.open()
  }
  fileDialog.onChange((files) => {
    if (files?.length && chosenFor && !chosenFor.context.signal.aborted)
      void add([...files], chosenFor)
  })

  return { accepting, progress, error, chooseFiles, drop, cancel }
}
export type FileDrop = ReturnType<typeof useFileDrop>
