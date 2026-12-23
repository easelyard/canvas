<script setup lang="ts">
import UIcon from '@nuxt/ui/components/Icon.vue'
import { useI18n } from 'vue-i18n'
import { computed, onUnmounted, ref, shallowRef } from 'vue'
import { useEventListener } from '@vueuse/core'
import { useHeaderCapacity } from '../../composables/header-capacity'
import CardHeader from '../canvas/CardHeader.vue'
import UModal from '../CanvasModal.vue'
import UButton from '@nuxt/ui/components/Button.vue'
import UDropdownMenu, { type DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue'
import UTheme from '@nuxt/ui/components/Theme.vue'
import { DialogTitle } from 'reka-ui'
import FileContent from './FileContent.vue'
import FileIcon from './FileIcon.vue'
import TextPreviewActions from './TextPreviewActions.vue'
import SitePreview from './SitePreview.vue'
import PreviewStatus from './PreviewStatus.vue'
import FileStepper from './FileStepper.vue'
import ToolTransition from '../ToolTransition.vue'
import {
  downloadPreviewCount,
  dismissDownloadPreview,
  previewVideo,
  reportDownloadError,
  stepDownloadPreview,
  type DownloadPreview,
} from '../../composables/files/downloads'
import { levelFiles } from '../../utils/files/asset-tree'
import { isMarkup } from '../../utils/files/markup'
import { originPreviewItem, textTools } from '../../utils/files/text-tools'
import { castControlBar, castPreloadBytes } from '../../utils/files/cast'
import { stepOffset } from '../../utils/files/preview-step'
import { downloadMedia } from '../../composables/files/media'
import { discardFrames } from '../../composables/files/retained-frame'
import { useMobileViewport } from '../../composables/viewport'
import { initialFileMode, type FileMode } from '../../composables/files/file-view'
import { useOriginPreview } from '../../composables/files/origin-preview'
import { assetSite, downloadSite } from '../../composables/files/site-preview'
import { sitePage } from '@easelyard/whiteboard'
import { useMobileLayout } from '../../composables/mobile-layout'
import { usePointerDismiss } from '../../composables/pointer-dismiss'
import { api } from '../../api/api'
import type { AssetView } from '../../../../shared/assets'
import { notify } from '../../composables/notify'
import { useViewStore } from '../../stores/view'

// The file or the site shown over the workspace. It stays the same dialog, with its size and
// fullscreen, while it steps through the files of one folder.
const props = defineProps<{ preview: DownloadPreview }>()
const { t, n } = useI18n()
const content = ref<InstanceType<typeof FileContent>>()
const expanded = ref(false)
const view = shallowRef<FileMode>(initialFileMode)
/** An Asset's site shows: on its own, or in place of the file that is a page of it. */
const siteShown = ref(props.preview.preview === 'site')
const originPreview = useOriginPreview()
const assetsEnabled = computed(() => useViewStore().features.includes('assets'))
const menuOpen = ref(false),
  menuTrigger = ref<InstanceType<typeof UButton>>()
const menuDismiss = usePointerDismiss(menuOpen, menuTrigger)
const mobile = useMobileLayout()
/** Waiting for the size the file has of its own: a large recording has one only once played. */
const sizing = computed(() => {
  const { preview, size } = props.preview
  return (
    (['image', 'video'].includes(preview) || (preview === 'cast' && size <= castPreloadBytes)) &&
    !content.value?.natural &&
    !content.value?.failed
  )
})
/**
 * The dialog's size before a step, which it keeps while the next file finds its own: a step changes
 * what the dialog shows, not the dialog, so it neither hides nor jumps meanwhile.
 */
const held = ref<{ width: number; height: number }>()
const preparing = computed(() => !expanded.value && sizing.value && !held.value)
const { viewport } = useMobileViewport(ref(true))
const mobileHeader = computed(() => mobile.value || viewport.value.width <= 600)
function download() {
  const { preview, asset, url, filename } = props.preview
  if (preview === 'site' && asset) downloadSite(asset)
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
const textActions = computed(() => {
  if (!content.value?.textReady) return []
  const { filename } = props.preview
  return [
    ...(siteShown.value ? [] : textTools(filename, view)),
    ...(page.value !== undefined ? [siteItem.value] : isMarkup(filename) ? [originItem.value] : []),
  ]
})
const actions = ref<HTMLElement>()
const showShortcut = useHeaderCapacity(actions, {
  touch: () => mobileHeader.value,
  shortcuts: () => ['download', ...textActions.value.map((item) => item.slot!)],
})
// A file of an Asset steps through the files beside it, in its folder, as its tree lists them.
const siblings = computed(() => {
  const { asset, path } = props.preview
  return asset && path ? levelFiles(asset.files, path) : []
})
const position = computed(() =>
  siblings.value.findIndex((file) => file.path === props.preview.path),
)
function step(offset: -1 | 1) {
  const file = siblings.value[position.value + offset]
  if (!file) return
  held.value = size.value
  view.value = initialFileMode
  siteShown.value = false
  stepDownloadPreview(file)
}
useEventListener(window, 'keydown', (event: KeyboardEvent) => {
  const offset = siblings.value.length > 1 && !preparing.value ? stepOffset(event) : undefined
  if (!offset || !siblings.value[position.value + offset]) return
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
const menu = computed<DropdownMenuItem[]>(() => [
  ...textActions.value.filter((item) => !showShortcut(item.slot!)),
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
    kind = props.preview.preview
  const natural = content.value?.natural
  let width = Math.min(1000, visible.width - (narrow ? 12 : 32))
  let height = Math.min(800, visible.height - (narrow ? 24 : 48))
  if (kind === 'file' || (content.value?.failed && ['image', 'video', 'cast'].includes(kind))) {
    width = Math.min(width, 480)
    height = Math.min(height, 200)
  } else if (kind === 'audio') {
    width = Math.min(width, 560)
    height = Math.min(height, 160)
  } else if (natural) {
    // The header, border, and (on narrow/touch headers) the bottom stepper bar. An image's zoom
    // bar and a recording's controls float over the picture, so neither adds height.
    const chrome = 46 + (mobileHeader.value && siblings.value.length > 1 ? 45 : 0),
      fixed = kind === 'cast' ? castControlBar : 0
    const scale = Math.min(
      1,
      Math.max(1, width - 2) / natural.width,
      Math.max(1, height - chrome - fixed) / Math.max(1, natural.height - fixed),
    )
    width = Math.min(width, Math.max(300, natural.width * scale + 2))
    height = Math.min(height, Math.max(126, (natural.height - fixed) * scale + fixed + chrome))
  } else if (sizing.value && held.value) return held.value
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
function openChanged(open: boolean) {
  if (!open) dismissDownloadPreview()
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
            v-if="preview.preview === 'site'"
            name="i-lucide-globe"
            class="me-2 inline-block size-4 align-middle text-dimmed"
          />
          <FileIcon v-else class="me-2" :name="preview.filename" :size="16" />
          <span>{{ preview.filename }}</span>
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
                  class: mobileHeader ? 'touch-target flex-none' : undefined,
                },
              }"
            >
              <ToolTransition :still="mobileHeader">
                <template v-for="{ slot } in textActions" :key="slot">
                  <TextPreviewActions
                    v-if="showShortcut(slot!)"
                    :items="textActions"
                    :only="slot"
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
                :ui="{ content: 'card-action-menu download-preview-menu min-w-40' }"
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
                @click="mobile ? leave() : dismissDownloadPreview()"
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
        :data-download-id="preview.id"
        :data-preview-kind="siteShown ? 'site' : preview.preview"
      >
        <SitePreview
          v-if="siteShown && preview.asset"
          :asset="preview.asset"
          :entry="preview.entry ?? page"
          :frame-key="`site:dialog:${preview.id}`"
        />
        <PreviewStatus v-if="sizing" overlay cover loading />
        <div v-if="preview.preview !== 'site'" v-show="!siteShown" class="contents">
          <FileContent
            :key="preview.id"
            ref="content"
            v-model:view="view"
            :kind="preview.preview"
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
                :message="
                  preview.preview === 'pdf' ? t('panels.preview.pdfUnavailable') : undefined
                "
                :download="preview.preview === 'file' ? t('panels.file.download') : undefined"
                @download="save"
              />
            </template>
          </FileContent>
        </div>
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
.download-preview-preparing .download-preview-header {
  border: 0;
  gap: 0.5rem;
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
  gap: 0.5rem;
  flex: 1;
  min-width: 0;
  font-size: var(--text-base);
  color: var(--ui-text);
  white-space: nowrap;
}
/* While a step prepares, the pending label says what is happening; actions keep their width. */
.download-preview-preparing .download-preview-actions {
  flex: none;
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
  height: 2.75rem;
  min-height: 2.75rem;
  padding: 0 0.5rem 0 0.75rem;
  gap: 0.5rem;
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
  gap: 0.25rem;
  align-items: center;
}
.download-preview-mobile .download-preview-header {
  padding: 0;
}
.download-preview-mobile .download-preview-title {
  padding-inline: 0.75rem 0.5rem;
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
