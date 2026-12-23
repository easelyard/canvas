<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { computed, onUnmounted, ref, shallowRef } from 'vue'
import { useEventListener } from '@vueuse/core'
import UModal from '../CanvasModal.vue'
import type { DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue'
import FileContent from './FileContent.vue'
import DownloadPreviewHeader from './DownloadPreviewHeader.vue'
import SitePreview from './SitePreview.vue'
import PreviewStatus from './PreviewStatus.vue'
import FileStepper from './FileStepper.vue'
import {
  dismissDownloadPreview,
  previewVideo,
  reportDownloadError,
  stepDownloadPreview,
  type DownloadPreview,
} from '../../composables/files/downloads'
import { useFileSteps } from '../../composables/files/file-steps'
import { isMarkup } from '../../utils/files/markup'
import { originPreviewItem, textTools } from '../../utils/files/text-tools'
import { castPreloadBytes } from '../../utils/files/cast'
import type { Size } from '../../utils/files/image-zoom'
import { previewSize } from '../../utils/files/preview-size'
import { stepOffset } from '../../utils/files/preview-step'
import { downloadMedia } from '../../composables/files/media'
import { discardFrames } from '../../composables/files/retained-frame'
import { useMobileViewport } from '../../composables/viewport'
import { initialFileMode, type FileMode } from '../../composables/files/file-view'
import { useOriginPreview } from '../../composables/files/origin-preview'
import { assetSite, downloadSite } from '../../composables/files/site-preview'
import { sitePage } from '@easelyard/whiteboard'
import { useMobileLayout } from '../../composables/mobile-layout'
import { api } from '../../api/api'
import type { AssetView } from '../../../../shared/assets'
import { notify } from '../../composables/notify'
import { useViewStore } from '../../stores/view'

// The file or the site shown over the workspace. It stays the same dialog, with its size and
// fullscreen, while it steps through the files of one folder.
const props = defineProps<{ preview: DownloadPreview }>()
const { t } = useI18n()
const content = ref<InstanceType<typeof FileContent>>()
const expanded = ref(false)
const view = shallowRef<FileMode>(initialFileMode)
/** An Asset's site shows: on its own, or in place of the file that is a page of it. */
const siteShown = ref(props.preview.kind === 'site')
const originPreview = useOriginPreview()
const assetsEnabled = computed(() => useViewStore().features.includes('assets'))
const mobile = useMobileLayout()
/** Waiting for the size the file has of its own: a large recording has one only once played. */
const sizing = computed(() => {
  const { kind, size } = props.preview
  return (
    (['image', 'video'].includes(kind) || (kind === 'cast' && size <= castPreloadBytes)) &&
    !content.value?.natural &&
    !content.value?.failed
  )
})
/**
 * The dialog's size before a step, which it keeps while the next file finds its own: a step changes
 * what the dialog shows, not the dialog, so it neither hides nor jumps meanwhile.
 */
const held = shallowRef<Size>()
const preparing = computed(() => !expanded.value && sizing.value && !held.value)
const { viewport } = useMobileViewport(ref(true))
const compact = computed(() => mobile.value || viewport.value.width <= 600)
function download() {
  const { kind, asset, url, filename } = props.preview
  if (kind === 'site' && asset) downloadSite(asset)
  else void downloadMedia(url, filename).catch(reportDownloadError)
}
/** The page of its Asset's site that the file is, if this browser previews one. */
const page = computed(() => {
  const { asset, path, originPreview } = props.preview
  return asset && path && !originPreview ? sitePage(assetSite(asset), path) : undefined
})
const siteItem = computed<DropdownMenuItem>(() => ({
  slot: 'site',
  label: t('panels.site.preview'),
  icon: 'i-lucide-globe',
  type: 'checkbox',
  checked: siteShown.value,
  onUpdateChecked: (shown) => (siteShown.value = shown),
}))
const originItem = computed(() => {
  const { url, filename, originPreview: available = false } = props.preview
  return originPreviewItem({
    available,
    busy: originPreview.busy.value,
    open: () => originPreview.open(url, filename),
  })
})
const tools = computed(() => {
  if (!content.value?.textReady) return []
  const { filename } = props.preview
  return [
    ...(siteShown.value ? [] : textTools(filename, view)),
    ...(page.value !== undefined ? [siteItem.value] : isMarkup(filename) ? [originItem.value] : []),
  ]
})
const { position, count, beside } = useFileSteps(
  () => props.preview.asset?.files ?? [],
  () => props.preview.path,
)
function step(offset: -1 | 1) {
  const file = beside(offset)
  if (!file) return
  held.value = size.value
  view.value = initialFileMode
  siteShown.value = false
  stepDownloadPreview(file)
}
useEventListener(window, 'keydown', (event: KeyboardEvent) => {
  const offset = preparing.value ? undefined : stepOffset(event)
  if (!offset || !beside(offset)) return
  event.preventDefault()
  step(offset)
})
/** A staged preview (`canvas open`, a scanned file) can be kept as an Asset of its terminal. */
const staged = computed(() => props.preview.url.startsWith('/api/downloads/'))
const keeping = ref(false)
async function keep() {
  if (keeping.value) return
  keeping.value = true
  try {
    const kept = await api<AssetView>(`${props.preview.url}/asset`, { method: 'POST', body: '{}' })
    notify.success(t('assets.saved'), { description: kept.name })
  } catch (reason) {
    notify.error(reason)
  } finally {
    keeping.value = false
  }
}
const more = computed<DropdownMenuItem[]>(() =>
  staged.value && assetsEnabled.value
    ? [{ label: t('assets.saveAsAsset'), icon: 'i-lucide-package-plus', onSelect: keep }]
    : [],
)
const size = computed(() =>
  sizing.value && held.value
    ? held.value
    : previewSize({
        viewport: viewport.value,
        kind: props.preview.kind,
        natural: content.value?.natural,
        failed: !!content.value?.failed,
        stepper: compact.value && count.value > 1,
      }),
)
const modalStyle = computed(() => {
  const visible = viewport.value,
    { width, height } = size.value
  return {
    '--preview-width': `${width}px`,
    '--preview-height': `${height}px`,
    '--preview-viewport-width': `${visible.width}px`,
    '--preview-viewport-height': `${visible.height}px`,
    '--preview-left': `${visible.left}px`,
    '--preview-top': `${visible.top}px`,
  }
})
/** The file's bytes are not the text its name says. */
function binary(kind: 'file' | 'video') {
  if (kind === 'video') return previewVideo(props.preview)
  download()
  dismissDownloadPreview()
}
function leave() {
  if (expanded.value) expanded.value = false
  else dismissDownloadPreview()
}
function stopEscape(event: Event) {
  event.stopPropagation()
  if (expanded.value) {
    event.preventDefault()
    expanded.value = false
  }
}
const modalContent = computed(() => ({
  style: modalStyle.value,
  'aria-busy': preparing.value,
  onEscapeKeyDown: stopEscape,
}))
onUnmounted(() => discardFrames('pdf:dialog:'))
</script>

<template>
  <UModal
    :open="true"
    :title="preview.filename"
    :fullscreen="expanded"
    :transition="false"
    :close="false"
    :content="modalContent"
    :ui="{
      content: [
        'download-preview-modal',
        preparing && 'download-preview-preparing',
        expanded && 'download-preview-fullscreen',
        compact && 'download-preview-mobile',
      ],
      header: 'download-preview-header-slot',
      body: 'download-preview-body',
    }"
    @update:open="(open) => open || dismissDownloadPreview()"
  >
    <template #header>
      <DownloadPreviewHeader
        v-model:expanded="expanded"
        :preview="preview"
        :tools="tools"
        :more="more"
        :position="position"
        :count="count"
        :compact="compact"
        :preparing="preparing"
        @step="step"
        @download="download"
        @close="dismissDownloadPreview"
      />
    </template>
    <template #body>
      <div
        class="download-preview-content"
        :inert="preparing || undefined"
        :aria-hidden="preparing || undefined"
        :data-download-id="preview.id"
        :data-preview-kind="siteShown ? 'site' : preview.kind"
      >
        <SitePreview
          v-if="siteShown && preview.asset"
          :asset="preview.asset"
          :entry="preview.entry ?? page"
          :frame-key="`site:dialog:${preview.id}`"
        />
        <PreviewStatus v-if="sizing" overlay cover loading />
        <div v-if="preview.kind !== 'site'" v-show="!siteShown" class="contents">
          <FileContent
            :key="preview.id"
            ref="content"
            v-model:view="view"
            :kind="preview.kind"
            :path="preview.url"
            :filename="preview.filename"
            :size="preview.size"
            :frame-key="`dialog:${preview.id}`"
            @binary="binary"
            @step="step"
            @escape="leave"
          >
            <template #default="{ download: save }">
              <PreviewStatus
                :message="preview.kind === 'pdf' ? t('panels.preview.pdfUnavailable') : undefined"
                :download="preview.kind === 'file' ? t('panels.file.download') : undefined"
                @download="save"
              />
            </template>
          </FileContent>
        </div>
      </div>
      <nav v-if="compact && count > 1 && !preparing" class="download-preview-step">
        <FileStepper :position="position" :count="count" mobile @step="step" />
      </nav>
    </template>
  </UModal>
</template>

<style>
.download-preview-modal {
  container-type: inline-size;
  --preview-safe-top: var(--mobile-safe-top, var(--ui-safe-top));
  --preview-safe-bottom: var(--mobile-safe-bottom, var(--ui-safe-bottom));
  --preview-frame-width: var(--mobile-width, var(--preview-viewport-width));
  --preview-frame-height: var(--dialog-height);
  display: grid;
  /* A definite column, so a nowrap title cannot size the track (and the body beside it) wider
     than the dialog. */
  grid-template-columns: minmax(0, 1fr);
  grid-template-rows: auto minmax(0, 1fr);
  gap: 0;
  position: fixed;
  left: calc(
    var(--mobile-left, var(--preview-left)) +
      (var(--preview-frame-width) + var(--ui-safe-left) - var(--ui-safe-right)) / 2
  );
  top: calc(
    var(--dialog-top) +
      (var(--preview-frame-height) + var(--preview-safe-top) - var(--preview-safe-bottom)) / 2
  );
  translate: -50% -50%;
  width: min(
    var(--preview-width),
    calc(var(--preview-frame-width) - 0.75rem - var(--ui-safe-left) - var(--ui-safe-right))
  );
  max-width: none;
  height: min(
    var(--preview-height),
    calc(
      var(--preview-frame-height) - 1.5rem - var(--preview-safe-top) - var(--preview-safe-bottom)
    )
  );
  max-height: none;
  overflow: auto;
  overscroll-behavior: contain;
  background: var(--surface);
  border: 1px solid var(--ui-border-accented);
  box-shadow: var(--dialog-shadow);
}
/* Media stays mounted while the transparent loading row waits for intrinsic size. */
.download-preview-modal.download-preview-preparing {
  width: auto;
  height: auto;
  min-width: 10rem;
  overflow: visible;
  background: transparent;
  border-color: transparent;
  box-shadow: none;
}
.download-preview-preparing .download-preview-body {
  position: absolute;
  inset: 0;
  visibility: hidden;
  pointer-events: none;
}
.download-preview-modal.download-preview-fullscreen {
  box-sizing: border-box;
  left: var(--mobile-left, var(--preview-left));
  top: var(--dialog-top);
  right: auto;
  bottom: auto;
  translate: none;
  width: var(--preview-frame-width);
  height: var(--preview-frame-height);
  max-width: none;
  max-height: none;
  border: 0;
  border-radius: 0;
  padding: var(--preview-safe-top) var(--ui-safe-right) var(--preview-safe-bottom)
    var(--ui-safe-left);
}
.download-preview-header-slot {
  display: contents;
}
/* A fullscreen touch preview's header is the screen's top edge: it pads the status bar and avoids
   the camera itself (CardHeader). */
.download-preview-fullscreen.download-preview-mobile {
  padding-top: 0;
}
.download-preview-body {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  padding: 0;
  overflow: hidden;
}
.download-preview-step {
  display: flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
  border-top: 1px solid var(--ui-border);
  background: var(--surface);
}
/* The picture or the recording sits on a stage of its own: inset from the dialog's edge, rounded,
   on a ground a step away from the dialog's, so the area it plays in reads as a region even where
   its own background matches. What asks for no stage (text, a site, a PDF) fills the dialog. */
.download-preview-content {
  position: relative;
  display: flex;
  flex: 1;
  flex-direction: column;
  width: 100%;
  min-width: 0;
  min-height: 0;
  padding: 0.5rem;
  background: var(--ui-bg);
}
.download-preview-content:is(
  [data-preview-kind='text'],
  [data-preview-kind='site'],
  [data-preview-kind='office'],
  [data-preview-kind='pdf']
) {
  padding: 0;
}
.download-preview-content .image-preview-viewer,
.download-preview-content .media-preview,
.download-preview-content .cast-preview {
  overflow: hidden;
  border: 1px solid var(--ui-border);
  border-radius: calc(var(--ui-radius) * 2);
  background: var(--ui-bg-elevated);
}
</style>
