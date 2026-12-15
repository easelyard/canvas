<script setup lang="ts">
import UIcon from '@nuxt/ui/components/Icon.vue'
import { useI18n } from 'vue-i18n'
import { computed, h, onBeforeUnmount, ref, watch } from 'vue'
import { useEventListener } from '@vueuse/core'
import { useHeaderCapacity } from '../../composables/header-capacity'
import CardHeader from '../canvas/CardHeader.vue'
import UModal from '../CanvasModal.vue'
import UButton from '@nuxt/ui/components/Button.vue'
import UDropdownMenu, { type DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue'
import UTheme from '@nuxt/ui/components/Theme.vue'
import { DialogTitle } from 'reka-ui'
import FileIcon from './FileIcon.vue'
import ImagePreview from './ImagePreview.vue'
import OfficePreview from './OfficePreview.vue'
import MediaPreview from './MediaPreview.vue'
import TextPreview from './TextPreview.vue'
import TextPreviewActions from './TextPreviewActions.vue'
import SitePreview from './SitePreview.vue'
import PreviewStatus from './PreviewStatus.vue'
import FileStepper from './FileStepper.vue'
import ToolTransition from '../ToolTransition.vue'
import {
  downloadPreview,
  downloadPreviewCount,
  dismissDownloadPreview,
  stepDownloadPreview,
  previewVideo,
} from '../../composables/files/downloads'
import { levelFiles } from '../../utils/files/asset-tree'
import { castControlBar, castPreloadBytes } from '../../utils/files/cast'
import { previewDialogKey, previewPreparing, stepOffset } from '../../utils/files/preview-step'
import {
  BinaryFileError,
  TransportStreamError,
  readTextPreview,
} from '../../utils/files/text-preview'
import { downloadMedia, useMediaUrl } from '../../composables/files/media'
import { lazySurface } from '../../utils/lazy-surface'
import { reportDownloadError } from '../../composables/files/downloads'
import { apiFetch } from '../../api/api'
import { useMobileViewport } from '../../composables/viewport'
import { useTextPreviewActions } from '../../composables/files/text-preview-actions'
import { useOriginPreview } from '../../composables/files/origin-preview'
import { assetSite, downloadSite } from '../../composables/files/site-preview'
import { sitePage } from '../../utils/files/site-preview'
import { useMobileLayout } from '../../composables/mobile-layout'
import { usePointerDismiss } from '../../composables/pointer-dismiss'
import { api } from '../../api/api'
import type { AssetView } from '../../../../shared/assets'
import { assetLabel } from '../../composables/files/assets'
import { notify } from '../../composables/notify'
import { useViewStore } from '../../stores/view'
// The recording player loads with the first recording shown.
const CastPreview = lazySurface(
  () => import('./CastPreview.vue'),
  () => h(PreviewStatus, { loading: true }),
)

const { t, n } = useI18n()

const pdfPreview = navigator.pdfViewerEnabled
/** What shows without a media ticket: text, documents and recordings are read through the API, a site
 * through its own frame, and a file without a preview is only offered. */
const ticketless = computed(() =>
  ['text', 'cast', 'office', 'file', 'site'].includes(downloadPreview.value?.preview || ''),
)
const {
  url: previewUrl,
  error: ticketError,
  retry: retryTicket,
  retryOnce: retryTicketOnce,
} = useMediaUrl(() => (ticketless.value ? undefined : downloadPreview.value?.url))
const text = ref('')
const loading = ref(false)
const error = ref<string | Error>('')
const truncated = ref(false)
const expanded = ref(false)
const rendered = ref(true),
  wrap = ref(false),
  formatted = ref(false),
  highlighted = ref(true)
const sitePreview = useOriginPreview()
const assetsEnabled = computed(() => useViewStore().features.includes('assets'))
const previewBusy = sitePreview.busy
function previewSite() {
  const item = downloadPreview.value
  if (item?.originPreview) void sitePreview.open(item.url, item.filename)
}
const menuOpen = ref(false),
  menuTrigger = ref<InstanceType<typeof UButton>>()
const menuDismiss = usePointerDismiss(menuOpen, menuTrigger)
const mobile = useMobileLayout()
/** The size an image, a video or a recording has of its own, which the dialog takes. */
const imageSize = ref<{ width: number; height: number }>()
/** Waiting for that size: a recording knows it once read, which a large one is only when played. */
const sizing = computed(() => {
  const preview = downloadPreview.value
  return (
    (['image', 'video'].includes(preview?.preview || '') ||
      (preview?.preview === 'cast' && preview.size <= castPreloadBytes)) &&
    !imageSize.value &&
    !error.value &&
    !ticketError.value
  )
})
/**
 * The dialog's size before a step, which it keeps while the next file finds its own: a step changes
 * what the dialog shows, not the dialog, so it neither hides nor jumps meanwhile.
 */
const held = ref<{ width: number; height: number }>()
const preparing = computed(() =>
  previewPreparing({ expanded: expanded.value, sizing: sizing.value, held: !!held.value }),
)
const { viewport } = useMobileViewport(ref(true))
const mobileHeader = computed(() => mobile.value || viewport.value.width <= 600)
function download() {
  const preview = downloadPreview.value
  if (preview?.preview === 'site' && preview.asset) downloadSite(preview.asset)
  else if (preview) void downloadMedia(preview.url, preview.filename).catch(reportDownloadError)
}
// An Asset's site shows in place of the file, from that page, or from where it opens.
const site = ref<{ entry?: string }>()
const sitePagePath = computed(() => {
  const item = downloadPreview.value
  return item?.asset && item.path && !item.originPreview
    ? sitePage(assetSite(item.asset), item.path)
    : undefined
})
function toggleSite() {
  site.value = site.value ? undefined : { entry: sitePagePath.value }
}
const textActions = useTextPreviewActions(
  () => downloadPreview.value?.filename || '',
  { rendered, wrap, formatted, highlighted },
  {
    originPreview: () => downloadPreview.value?.originPreview,
    busy: previewBusy,
    preview: previewSite,
    site: () => (sitePagePath.value !== undefined ? !!site.value : undefined),
    toggleSite,
  },
)
const textShortcuts = computed(() =>
  downloadPreview.value?.preview === 'text' && !loading.value && !error.value
    ? textActions.value.map((item) => item.slot!)
    : [],
)
const actions = ref<HTMLElement>()
const showShortcut = useHeaderCapacity(actions, {
  touch: () => mobileHeader.value,
  shortcuts: () => ['download', ...textShortcuts.value],
})
// A file of an Asset steps through the files beside it, in its folder, as its tree lists them.
const siblings = computed(() => {
  const item = downloadPreview.value
  return item?.asset && item.path && item.preview !== 'site'
    ? levelFiles(item.asset.files, item.path)
    : []
})
const position = computed(() =>
  siblings.value.findIndex((file) => file.path === downloadPreview.value?.path),
)
function step(offset: -1 | 1) {
  const file = siblings.value[position.value + offset]
  if (!file) return
  held.value = size.value
  stepDownloadPreview(file)
}
useEventListener(window, 'keydown', (event: KeyboardEvent) => {
  const offset = siblings.value.length > 1 && !preparing.value ? stepOffset(event) : undefined
  if (!offset || !siblings.value[position.value + offset]) return
  event.preventDefault()
  step(offset)
})
/** A staged preview (`canvas open`, a scanned file) can be kept as an Asset of its terminal. */
const staged = computed(() => downloadPreview.value?.url.startsWith('/api/downloads/'))
const keeping = ref(false)
async function keep() {
  const preview = downloadPreview.value
  if (!preview || keeping.value) return
  keeping.value = true
  try {
    const kept = await api<AssetView>(`${preview.url}/asset`, { method: 'POST', body: '{}' })
    notify.success(t('assets.saved'), { description: assetLabel(kept) })
  } catch (reason) {
    notify.error(reason)
  } finally {
    keeping.value = false
  }
}
const menu = computed<DropdownMenuItem[]>(() => [
  ...(downloadPreview.value?.preview === 'text' && !loading.value && !error.value
    ? textActions.value.filter((item) => !item.slot || !showShortcut(item.slot))
    : []),
  ...(!showShortcut('download')
    ? [{ label: t('panels.file.download'), icon: 'i-lucide-download', onSelect: download }]
    : []),
  ...(staged.value && assetsEnabled.value
    ? [{ label: t('assets.saveAsAsset'), icon: 'i-lucide-package-plus', onSelect: keep }]
    : []),
  {
    label: t(expanded.value ? 'panels.preview.exitFullscreen' : 'panels.preview.fullscreen'),
    icon: expanded.value ? 'i-lucide-minimize' : 'i-lucide-maximize',
    onSelect: () => {
      expanded.value = !expanded.value
    },
  },
  ...(expanded.value
    ? [{ label: t('panels.preview.close'), icon: 'i-lucide-x', onSelect: dismissDownloadPreview }]
    : []),
])
/**
 * The dialog's size: a file with a size of its own (an image, a video, a recording) takes it,
 * scaled down to fit; what holds only a sentence is small; anything else fills what it may.
 */
const size = computed(() => {
  const visible = viewport.value,
    narrow = visible.width <= 600,
    kind = downloadPreview.value?.preview || ''
  let width = Math.min(1000, visible.width - (narrow ? 12 : 32))
  let height = Math.min(800, visible.height - (narrow ? 24 : 48))
  if (['image', 'video', 'cast'].includes(kind) && imageSize.value) {
    const image = imageSize.value
    // The header, border, and (on narrow/touch headers) the bottom stepper bar. An image's zoom
    // bar and a recording's controls float over the picture, so neither adds height.
    const chrome = 46 + (mobileHeader.value && siblings.value.length > 1 ? 45 : 0),
      fixed = kind === 'cast' && !error.value ? castControlBar : 0
    const scale = Math.min(
      1,
      Math.max(1, width - 2) / image.width,
      Math.max(1, height - chrome - fixed) / Math.max(1, image.height - fixed),
    )
    width = Math.min(width, Math.max(300, image.width * scale + 2))
    height = Math.min(height, Math.max(126, (image.height - fixed) * scale + fixed + chrome))
  } else if (sizing.value && held.value) return held.value
  else if (
    (['image', 'video', 'cast'].includes(kind) && (error.value || ticketError.value)) ||
    kind === 'file'
  ) {
    width = Math.min(width, 480)
    height = Math.min(height, 200)
  } else if (kind === 'audio') {
    width = Math.min(width, 560)
    height = Math.min(height, 160)
  }
  return { width: Math.max(1, width), height: Math.max(1, height) }
})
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
let request: AbortController | undefined

async function loadText() {
  const preview = downloadPreview.value
  if (!preview || preview.preview !== 'text') return
  request?.abort()
  const current = (request = new AbortController())
  loading.value = true
  error.value = ''
  try {
    const result = await readTextPreview(
      `${preview.url}${preview.url.includes('?') ? '&' : '?'}preview=1`,
      preview.size,
      current.signal,
      apiFetch,
      preview.filename,
    )
    if (request !== current || current.signal.aborted) return
    text.value = result.text
    truncated.value = result.truncated
  } catch (reason) {
    if (request === current && !current.signal.aborted) {
      if (reason instanceof TransportStreamError) previewVideo(preview)
      else if (reason instanceof BinaryFileError) {
        download()
        dismissDownloadPreview()
      } else error.value = reason instanceof Error ? reason : 'panels.preview.unavailable'
    }
  } finally {
    if (request === current) loading.value = false
  }
}
const dialogKey = computed(() => previewDialogKey(downloadPreview.value))
/**
 * Dialog-session state resets only when a new preview session starts or the dialog closes;
 * stepping across sibling files keeps the same dialog key and therefore keeps fullscreen/size.
 */
watch(dialogKey, () => {
  held.value = undefined
  expanded.value = false
  menuOpen.value = false
})
watch(
  downloadPreview,
  (preview) => {
    request?.abort()
    request = undefined
    text.value = ''
    error.value = ''
    truncated.value = false
    site.value =
      preview?.preview === 'site' ? (preview.entry ? { entry: preview.entry } : {}) : undefined
    imageSize.value = undefined
    rendered.value = true
    wrap.value = false
    formatted.value = false
    highlighted.value = true
    loading.value = preview?.preview === 'image' || preview?.preview === 'video'
    if (preview?.preview === 'text') void loadText()
  },
  { immediate: true },
)
/** The file shown has its own size, or will not get one: the dialog no longer holds the last. */
function sized(size?: { width: number; height: number }) {
  loading.value = false
  imageSize.value = size
  held.value = undefined
}
function imageLoaded(id: string, width: number, height: number) {
  if (id === downloadPreview.value?.id) sized({ width, height })
}
function mediaFailed() {
  if (retryTicketOnce()) return
  sized()
  error.value = 'panels.preview.mediaUnavailable'
}
function mediaLoaded(width: number, height: number) {
  sized({ width, height })
}
function imageFailed(id: string) {
  if (id !== downloadPreview.value?.id) return
  if (retryTicketOnce()) return
  sized()
  error.value = 'panels.preview.unavailable'
}
function openChanged(open: boolean) {
  if (!open) dismissDownloadPreview()
}
function preventReturnFocus(event: Event) {
  event.preventDefault()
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
  onCloseAutoFocus: preventReturnFocus,
  onEscapeKeyDown: stopEscape,
}))
onBeforeUnmount(() => request?.abort())
</script>

<template>
  <UModal
    v-if="downloadPreview"
    :key="dialogKey"
    :open="true"
    :title="downloadPreview.filename"
    :fullscreen="expanded"
    :transition="false"
    :close="false"
    :content="modalContent"
    :ui="{
      content: `download-preview-modal${preparing ? ' download-preview-preparing' : ''}${expanded ? ' download-preview-fullscreen' : ''}${mobileHeader ? ' download-preview-mobile' : ''}`,
      header: 'download-preview-header-slot',
      body: 'download-preview-body',
    }"
    @update:open="openChanged"
  >
    <template #header>
      <CardHeader
        class="download-preview-header"
        :split="mobileHeader"
        :edge="mobileHeader && expanded"
      >
        <span v-if="preparing" class="download-preview-pending" role="status">
          <UIcon
            name="i-lucide-loader-circle"
            class="spinner size-3.5 shrink-0 motion-safe:animate-spin"
          />
          {{ t('common.loading') }}
        </span>
        <DialogTitle class="download-preview-title" :class="{ 'sr-only': preparing }">
          <UIcon
            v-if="downloadPreview.preview === 'site'"
            name="i-lucide-globe"
            class="me-2 inline-block size-4 align-middle text-dimmed"
          />
          <FileIcon v-else class="me-2" :name="downloadPreview.filename" :size="16" />
          <span>{{ downloadPreview.filename }}</span>
          <span
            v-if="downloadPreviewCount > 1"
            class="download-preview-count"
            :aria-label="t('panels.preview.remaining', downloadPreviewCount - 1)"
          >
            +{{ n(downloadPreviewCount - 1) }}
          </span>
        </DialogTitle>
        <template #actions>
          <div ref="actions" class="download-preview-actions">
            <UTheme
              :props="{
                button: {
                  color: 'neutral',
                  variant: 'ghost',
                  activeColor: 'primary',
                  activeVariant: 'soft',
                  square: true,
                  class: mobileHeader
                    ? 'min-w-[44px] min-h-[44px] flex-none justify-center'
                    : undefined,
                },
              }"
            >
              <ToolTransition :still="mobileHeader">
                <template v-for="key in textShortcuts" :key="key">
                  <TextPreviewActions
                    v-if="showShortcut(key)"
                    v-model:rendered="rendered"
                    v-model:wrap="wrap"
                    v-model:formatted="formatted"
                    v-model:highlighted="highlighted"
                    :only="key"
                    :filename="downloadPreview.filename"
                    :origin-preview="downloadPreview.originPreview"
                    :preview-busy="previewBusy"
                    :site="sitePagePath !== undefined ? !!site : undefined"
                    @preview="previewSite"
                    @site="toggleSite"
                  />
                </template>
              </ToolTransition>
              <FileStepper
                v-if="!mobileHeader && siblings.length > 1 && !preparing"
                :position="position"
                :count="siblings.length"
                @step="step"
              />
              <UButton
                v-if="!preparing && showShortcut('download')"
                class="download-preview-download"
                icon="i-lucide-download"
                :aria-label="t('panels.file.download')"
                :title="t('panels.file.download')"
                @click="download"
              />
              <UDropdownMenu
                v-if="mobileHeader && !preparing"
                v-model:open="menuOpen"
                :modal="false"
                :items="menu"
                :content="{ align: 'end', ...menuDismiss }"
                :ui="{ content: 'card-action-menu download-preview-menu min-w-[160px]' }"
              >
                <UButton
                  ref="menuTrigger"
                  icon="i-lucide-ellipsis"
                  :active="menuOpen"
                  :aria-label="t('common.more')"
                  :title="t('common.more')"
                />
              </UDropdownMenu>
              <UButton
                v-else-if="!preparing"
                class="download-preview-expand"
                :icon="expanded ? 'i-lucide-minimize' : 'i-lucide-maximize'"
                :active="expanded"
                :aria-label="
                  t(expanded ? 'panels.preview.exitFullscreen' : 'panels.preview.fullscreen')
                "
                :title="t(expanded ? 'panels.preview.exitFullscreen' : 'panels.preview.fullscreen')"
                :aria-pressed="expanded"
                @click="expanded = !expanded"
              />
              <UButton
                class="download-preview-close"
                :icon="mobile && expanded ? 'i-lucide-minimize' : 'i-lucide-x'"
                :aria-label="
                  t(mobile && expanded ? 'panels.preview.exitFullscreen' : 'panels.preview.close')
                "
                :title="
                  t(mobile && expanded ? 'panels.preview.exitFullscreen' : 'panels.preview.close')
                "
                @click="mobile && expanded ? (expanded = false) : dismissDownloadPreview()"
              />
            </UTheme>
          </div>
        </template>
      </CardHeader>
    </template>
    <template #body>
      <div
        class="download-preview-content"
        :inert="preparing || undefined"
        :aria-hidden="preparing || undefined"
        :data-download-id="downloadPreview.id"
        :data-preview-kind="site ? 'site' : downloadPreview.preview"
      >
        <SitePreview
          v-if="site && downloadPreview.asset"
          :asset="downloadPreview.asset"
          :entry="site.entry"
          :frame-key="`site:dialog:${downloadPreview.id}`"
          focusable
        />
        <PreviewStatus v-if="ticketError && !previewUrl" overlay :retry="retryTicket" />
        <PreviewStatus v-else-if="loading || (!ticketless && !previewUrl)" overlay loading />
        <PreviewStatus
          v-if="
            !site &&
            error &&
            downloadPreview.preview !== 'audio' &&
            downloadPreview.preview !== 'video'
          "
          overlay
          :message="error instanceof Error ? error.message : t(error)"
          :retry="downloadPreview.preview === 'text' ? loadText : undefined"
        />
        <ImagePreview
          v-if="downloadPreview.preview === 'image' && previewUrl && !error"
          :id="downloadPreview.id"
          :key="downloadPreview.id"
          :src="previewUrl"
          :alt="downloadPreview.filename"
          @loaded="imageLoaded"
          @failed="imageFailed"
        />
        <MediaPreview
          v-else-if="
            (downloadPreview.preview === 'audio' || downloadPreview.preview === 'video') &&
            previewUrl
          "
          :key="downloadPreview.id"
          :kind="downloadPreview.preview"
          :src="previewUrl"
          :title="downloadPreview.filename"
          @download="download"
          @loaded="mediaLoaded"
          @failed="mediaFailed"
        />
        <OfficePreview
          v-else-if="downloadPreview.preview === 'office'"
          :key="downloadPreview.id"
          :path="downloadPreview.url"
          :filename="downloadPreview.filename"
          :size="downloadPreview.size"
          @step="step"
          @escape="expanded ? (expanded = false) : dismissDownloadPreview()"
          @download="download"
        />
        <CastPreview
          v-else-if="downloadPreview.preview === 'cast'"
          :key="downloadPreview.id"
          :path="downloadPreview.url"
          :title="downloadPreview.filename"
          :size="downloadPreview.size"
          @download="download"
          @loaded="mediaLoaded"
          @failed="sized()"
        />
        <PreviewStatus
          v-else-if="downloadPreview.preview === 'file'"
          overlay
          :message="t('panels.preview.unavailable')"
          :download="t('panels.file.download')"
          @download="download"
        />
        <template v-else-if="downloadPreview.preview === 'pdf'">
          <iframe
            v-if="pdfPreview && previewUrl"
            class="download-preview-pdf"
            :src="previewUrl"
            :title="downloadPreview.filename"
            referrerpolicy="no-referrer"
          />
          <PreviewStatus v-else overlay :message="t('panels.preview.pdfUnavailable')" />
        </template>
        <template v-else-if="downloadPreview.preview === 'text' && !site && !loading && !error">
          <TextPreview
            v-model:formatted="formatted"
            v-model:highlighted="highlighted"
            :text="text"
            :filename="downloadPreview.filename"
            :rendered="rendered"
            :wrap="wrap"
          />
          <div v-if="truncated" class="download-preview-truncated">
            {{ t('panels.preview.truncated') }}
          </div>
        </template>
      </div>
      <nav v-if="mobileHeader && siblings.length > 1 && !preparing" class="download-preview-step">
        <FileStepper :position="position" :count="siblings.length" mobile @step="step" />
      </nav>
    </template>
  </UModal>
</template>

<style>
.download-preview-modal {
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
    calc(var(--preview-frame-width) - 12px - var(--ui-safe-left) - var(--ui-safe-right))
  );
  max-width: none;
  height: min(
    var(--preview-height),
    calc(var(--preview-frame-height) - 24px - var(--preview-safe-top) - var(--preview-safe-bottom))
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
  min-width: 160px;
  overflow: visible;
  background: transparent;
  border-color: transparent;
  box-shadow: none;
}
.download-preview-preparing .download-preview-header {
  border: 0;
  gap: 8px;
}
.download-preview-preparing .download-preview-body {
  position: absolute;
  inset: 0;
  visibility: hidden;
  pointer-events: none;
}
.download-preview-pending {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1;
  font-size: var(--text-base);
  color: var(--ui-text);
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
.download-preview-header {
  display: flex;
  min-width: 0;
  align-items: center;
  height: 44px;
  min-height: 44px;
  padding: 0 8px 0 12px;
  gap: 8px;
  border-bottom: 1px solid var(--ui-border);
}
.download-preview-title {
  display: block;
  flex: 1;
  min-width: 0;
  font-size: var(--text-base);
  font-weight: 500;
  letter-spacing: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--ui-text);
}
.download-preview-count {
  font-size: var(--text-xs);
  color: var(--ui-text-muted);
  font-variant-numeric: tabular-nums;
}
.download-preview-actions {
  position: relative;
  display: flex;
  flex: none;
  gap: 2px;
  align-items: center;
}
.download-preview-mobile .download-preview-header {
  padding: 0;
}
.download-preview-mobile .download-preview-title {
  padding-inline: 12px 8px;
}
/* A touch header's actions fill its trailing half, which decides how many commands show. */
.download-preview-mobile .download-preview-actions {
  flex: 1 1 auto;
  gap: 0;
  min-width: 0;
  justify-content: flex-end;
}
.download-preview-modal {
  container-type: inline-size;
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
  padding: 8px;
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
.download-preview-content .cast-preview {
  --preview-stage: var(--terminal-bg);
}
.download-preview-content .image-preview-viewer,
.download-preview-content .media-preview,
.download-preview-content .cast-preview {
  overflow: hidden;
  border: 1px solid var(--ui-border);
  border-radius: calc(var(--ui-radius) * 2);
  background: var(--preview-stage, var(--ui-bg-elevated));
}
.download-preview-pdf {
  display: block;
  flex: 1;
  width: 100%;
  height: 100%;
  border: 0;
  background: var(--paper);
  color-scheme: light;
}

.download-preview-truncated {
  padding: 7px 12px;
  border-top: 1px solid var(--ui-border);
  flex: none;
  font-size: var(--text-xs);
  color: var(--ui-text-muted);
}
</style>
