<script setup lang="ts">
import UIcon from '@nuxt/ui/components/Icon.vue'
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import UAlert from '@nuxt/ui/components/Alert.vue'
import UModal from '../CanvasModal.vue'
import UButton from '@nuxt/ui/components/Button.vue'
import UDropdownMenu, { type DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue'
import type { WindowContentItem, WindowContentScan } from '../../../../shared/window-content'
import { api, ApiError, apiContext, requireCurrentApi, segment, uuid } from '../../api/api'
import UCheckbox from '@nuxt/ui/components/Checkbox.vue'
import type { AssetView } from '../../../../shared/assets'
import { assetLabel, useAssetOrder, useAssetPage, useAssets } from '../../composables/files/assets'
import { confirmAssetReplace } from '../../composables/workspace/dialogs'
import { notify } from '../../composables/notify'
import { openWindowFile, scanWindow } from '../../utils/terminal/content-scan'
import { shownScreen } from '../../composables/terminal/terminal-session'
import { publicWebUrl } from '../../utils/terminal/terminal-links'
import { copyText } from '../../utils/clipboard'
import { presentDownload } from '../../composables/files/downloads'
import { filePreview } from '../../utils/files/file-preview'
import FileIcon from '../files/FileIcon.vue'
import { forwardSourceUrl, presentUrl } from '../../composables/terminal/urls'
import { useMobileLayout } from '../../composables/mobile-layout'
import { useWorkspaceStore } from '../../stores/workspace'

type Target = { runtimeId: string; spaceId: string; windowId: string; name: string }
type FileItem = Extract<WindowContentItem, { kind: 'file' }>
type FileAction = 'download' | 'preview'
const props = defineProps<{ target: Target | null }>()
const emit = defineEmits<{ close: [] }>()
const { t, n } = useI18n()
const touch = useMobileLayout()
const workspace = useWorkspaceStore()
const result = shallowRef<{ scan: WindowContentScan; target: Target }>()
const loading = ref(false)
const opening = ref('')
const error = shallowRef<string | Error>('')
const assets = useAssets()
/** Files chosen to keep as one Asset; Assets of this window can take them too. */
const chosen = ref<string[]>([])
const saving = ref(false)
const addOpen = ref(false)
// The window's latest Assets, offered while files are chosen.
const order = useAssetOrder()
const { result: windowPage } = useAssetPage(() =>
  props.target && chosen.value.length
    ? {
        order: order.value,
        size: 100,
        page: 1,
        window: { runtimeId: props.target.runtimeId, windowId: props.target.windowId },
      }
    : undefined,
)
const windowAssets = computed(() => windowPage.value?.items ?? [])
const errorMessage = computed(() =>
  error.value instanceof Error ? error.value.message : error.value ? t(error.value) : '',
)
const panes = computed(
  () =>
    result.value?.scan.panes
      .filter((pane) => pane.items.length)
      .map((pane) => ({
        ...pane,
        items: pane.items.map((item) => ({
          ...item,
          previewable:
            item.kind === 'file' && !!item.path && filePreview({ filename: item.path }) !== 'file',
          displayLabel:
            item.kind === 'file'
              ? item.label.split('/').filter(Boolean).at(-1) || item.label
              : item.label,
          href: item.kind === 'link' ? publicWebUrl(item.url) : undefined,
        })),
      })) || [],
)
const windowPath = (target: Target) =>
  `/api/runtimes/${segment(target.runtimeId)}/spaces/${segment(target.spaceId)}/windows/${segment(target.windowId)}`
let scanRequest: AbortController | undefined
let fileRequest: AbortController | undefined
let retryItem: { item: FileItem; action: FileAction } | undefined

function cancelRequests() {
  scanRequest?.abort()
  scanRequest = undefined
  fileRequest?.abort()
  fileRequest = undefined
  loading.value = false
  opening.value = ''
}
async function scan() {
  const target = props.target
  if (!target) return
  cancelRequests()
  result.value = undefined
  error.value = ''
  retryItem = undefined
  const current = (scanRequest = new AbortController())
  loading.value = true
  try {
    const snapshot = await scanWindow(
      windowPath(target),
      () => shownScreen(target),
      apiContext(),
      current.signal,
    )
    if (scanRequest !== current || current.signal.aborted || props.target !== target) return
    result.value = { scan: snapshot, target }
  } catch (reason) {
    if (scanRequest === current && !current.signal.aborted && props.target === target)
      error.value = reason instanceof Error ? reason : 'panels.scan.failed'
  } finally {
    if (scanRequest === current) {
      scanRequest = undefined
      loading.value = false
    }
  }
}
function close(open = false) {
  if (open) return
  cancelRequests()
  emit('close')
}
async function openFile(item: FileItem, action: FileAction = 'download') {
  const snapshot = result.value
  if (!snapshot || !item.path || opening.value || loading.value || props.target !== snapshot.target)
    return
  const context = apiContext()
  const current = (fileRequest = new AbortController())
  opening.value = item.id
  error.value = ''
  retryItem = undefined
  try {
    const file = await openWindowFile(
      windowPath(snapshot.target),
      item.path,
      context,
      current.signal,
    )
    if (
      fileRequest !== current ||
      current.signal.aborted ||
      result.value !== snapshot ||
      props.target !== snapshot.target
    )
      return
    await presentDownload(file, action === 'download')
  } catch (reason) {
    if (!current.signal.aborted && result.value === snapshot && props.target === snapshot.target) {
      error.value = reason instanceof Error ? reason : 'panels.scan.openFailed'
      retryItem = { item, action }
    }
  } finally {
    if (fileRequest === current) {
      fileRequest = undefined
      opening.value = ''
    }
  }
}
function retry() {
  if (retryItem) void openFile(retryItem.item, retryItem.action)
  else void scan()
}
/** Keeps the chosen files as one new Asset of this window, or adds them to `to`. */
async function save(to?: AssetView, replace = false): Promise<void> {
  const snapshot = result.value
  if (!snapshot || saving.value || !chosen.value.length) return
  saving.value = true
  error.value = ''
  try {
    const kept = await api<AssetView>(`${windowPath(snapshot.target)}/files/save`, {
      method: 'POST',
      body: JSON.stringify({
        paths: chosen.value,
        ...(to ? { to: to.id } : {}),
        ...(replace ? { replace: true } : {}),
      }),
    })
    chosen.value = []
    notify.success(t('assets.saved'), { description: assetLabel(kept) })
  } catch (reason) {
    const paths =
      reason instanceof ApiError ? (reason.body as { paths?: string[] })?.paths : undefined
    if (to && paths) {
      saving.value = false
      if (await confirmAssetReplace(paths)) await save(to, true)
    } else error.value = reason instanceof Error ? reason : 'panels.scan.openFailed'
  } finally {
    saving.value = false
  }
}
const addItems = computed<DropdownMenuItem[]>(() =>
  windowAssets.value.map((asset) => ({
    label: assetLabel(asset),
    onSelect: () => void save(asset),
  })),
)
async function openLink(item: Extract<WindowContentItem, { kind: 'link' }>) {
  const snapshot = result.value,
    context = apiContext()
  if (!snapshot || opening.value || props.target !== snapshot.target) return
  const current = (fileRequest = new AbortController())
  opening.value = item.id
  error.value = ''
  try {
    const opened = await forwardSourceUrl(
      workspace.runtimes.find((runtime) => runtime.id === snapshot.target.runtimeId)
        ?.connectionId || '',
      item.url,
      context,
      current.signal,
    )
    if (current.signal.aborted || result.value !== snapshot || props.target !== snapshot.target)
      return
    fileRequest = undefined
    opening.value = ''
    emit('close')
    await nextTick()
    requireCurrentApi(context)
    presentUrl({ id: uuid(), ...opened })
  } catch (reason) {
    if (!current.signal.aborted && result.value === snapshot)
      error.value = reason instanceof Error ? reason : 'panels.scan.openFailed'
  } finally {
    if (fileRequest === current) {
      fileRequest = undefined
      opening.value = ''
    }
  }
}
function copy(item: WindowContentItem) {
  void copyText(item.kind === 'link' ? item.url : item.path || item.label)
}
const modalContent = {
  onCloseAutoFocus: (event: Event) => event.preventDefault(),
  onEscapeKeyDown: (event: Event) => event.stopPropagation(),
}
watch(
  () => props.target,
  (target) => {
    cancelRequests()
    result.value = undefined
    error.value = ''
    chosen.value = []
    retryItem = undefined
    if (target) void scan()
  },
  { immediate: true },
)
onBeforeUnmount(() => {
  cancelRequests()
})
</script>

<template>
  <UModal
    v-if="target"
    :open="true"
    :transition="false"
    :title="t('panels.scan.title')"
    :description="target.name"
    :content="modalContent"
    :ui="{
      content: 'content-scan-modal [--dialog-width:620px]',
      wrapper: 'min-w-0 flex-1',
      description: 'truncate',
      close: 'static',
      body: 'p-0 sm:p-0',
    }"
    @update:open="close"
  >
    <template #actions>
      <UButton
        color="neutral"
        variant="ghost"
        square
        icon="i-lucide-refresh-cw"
        :disabled="loading || !!opening"
        :aria-label="t('panels.scan.refresh')"
        :title="t('panels.scan.refresh')"
        @click="scan"
      />
    </template>
    <template #body>
      <UAlert
        v-if="error"
        color="error"
        variant="subtle"
        :title="errorMessage"
        :actions="[
          {
            label: t('common.retry'),
            color: 'neutral',
            variant: 'outline',
            disabled: loading || !!opening,
            onClick: retry,
          },
        ]"
        role="alert"
        class="m-3 [overflow-wrap:anywhere]"
      />
      <div
        v-if="loading"
        class="flex min-h-32 items-center justify-center gap-2 text-sm text-muted"
        role="status"
      >
        <UIcon
          name="i-lucide-loader-circle"
          class="spinner size-3.5 shrink-0 motion-safe:animate-spin"
        />
        {{ t('common.loading') }}
      </div>
      <section
        v-for="pane in panes"
        :key="pane.id"
        class="content-scan-pane border-default p-2 not-first:border-t"
        :data-scan-pane="pane.id"
      >
        <header class="flex min-w-0 items-center gap-3 px-1.5 pt-1 pb-1.5 text-xs text-muted">
          <strong class="max-w-[45%] flex-none truncate font-medium text-toned">
            {{ pane.name || t('terminal.pane', { name: pane.id.split(':').at(-1) || pane.id }) }}
          </strong>
          <span v-if="pane.cwd" class="content-scan-mono min-w-0 truncate" :title="pane.cwd">
            {{ pane.cwd }}
          </span>
        </header>
        <div
          v-for="item in pane.items"
          :key="item.id"
          class="content-scan-item grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-0.5"
          :data-scan-item="item.id"
          :data-item-kind="item.kind"
          :aria-busy="opening === item.id"
        >
          <div
            v-if="item.kind === 'file'"
            class="flex min-w-0 items-center gap-2 px-2 py-1.5"
            :title="item.path || item.label"
          >
            <UCheckbox
              v-if="item.path && assets.enabled.value"
              :model-value="chosen.includes(item.path)"
              :aria-label="item.displayLabel"
              @update:model-value="
                (value) =>
                  (chosen = value
                    ? [...chosen, item.path!]
                    : chosen.filter((path) => path !== item.path))
              "
            />
            <UIcon
              v-if="opening === item.id"
              name="i-lucide-loader-circle"
              class="size-4 shrink-0 motion-safe:animate-spin"
            />
            <FileIcon v-else class="shrink-0" :name="item.displayLabel" :size="16" />
            <span class="min-w-0 flex-1">
              <span class="content-scan-mono block truncate text-sm text-highlighted">
                {{ item.displayLabel }}
              </span>
              <span
                v-if="item.path !== item.displayLabel"
                class="block truncate text-xs text-muted"
              >
                {{ item.path || t('panels.scan.unresolved') }}
              </span>
            </span>
          </div>
          <UButton
            v-else
            color="neutral"
            variant="ghost"
            icon="i-lucide-globe"
            class="content-scan-open min-w-0 justify-start gap-2 px-2 text-left font-normal"
            :href="item.href"
            :target="item.href ? '_blank' : undefined"
            :rel="item.href ? 'noopener noreferrer' : undefined"
            :loading="opening === item.id"
            :disabled="!item.href && !!opening"
            :title="item.url"
            @click="item.href ? undefined : openLink(item)"
          >
            <span class="min-w-0 flex-1">
              <span class="content-scan-mono block truncate text-sm text-highlighted">
                {{ item.href ? item.label : item.displayLabel }}
              </span>
              <span
                v-if="!item.href || item.url !== item.label"
                class="block truncate text-xs text-muted"
              >
                {{ item.href ? item.url : t('urls.open') }}
              </span>
            </span>
          </UButton>
          <UButton
            color="neutral"
            variant="ghost"
            square
            icon="i-lucide-copy"
            :size="touch ? 'xl' : 'md'"
            :class="touch ? 'min-h-[44px] min-w-[44px] justify-center' : ''"
            :aria-label="t(item.kind === 'file' ? 'panels.scan.copyPath' : 'panels.scan.copyLink')"
            :title="t(item.kind === 'file' ? 'panels.scan.copyPath' : 'panels.scan.copyLink')"
            @click="copy(item)"
          />
          <div
            v-if="item.kind === 'file' && item.path"
            class="col-span-full flex flex-wrap gap-1 pb-1.5 ps-7"
          >
            <UButton
              v-if="item.previewable"
              color="neutral"
              variant="ghost"
              size="xs"
              icon="i-lucide-eye"
              :label="t('panels.scan.preview')"
              :disabled="!!opening"
              @click="openFile(item, 'preview')"
            />
            <UButton
              color="neutral"
              variant="ghost"
              size="xs"
              icon="i-lucide-download"
              :label="t('panels.file.download')"
              :disabled="!!opening"
              @click="openFile(item)"
            />
          </div>
        </div>
      </section>
      <p
        v-if="result?.scan.truncated"
        class="m-0 border-t border-default px-3.5 py-2 text-xs text-muted"
      >
        {{ t('panels.scan.truncated') }}
      </p>
      <p
        v-if="result?.scan.incomplete"
        class="m-0 border-t border-default px-3.5 py-2 text-xs text-muted"
      >
        {{ t('panels.scan.incomplete') }}
      </p>
      <span class="sr-only" role="status">{{ opening ? t('panels.scan.staging') : '' }}</span>
    </template>
    <template v-if="assets.enabled.value && chosen.length" #footer>
      <UDropdownMenu
        v-if="addItems.length"
        v-model:open="addOpen"
        :items="addItems"
        :content="{ side: 'top' }"
      >
        <UButton
          :active="addOpen"
          color="neutral"
          variant="outline"
          trailing-icon="i-lucide-chevron-up"
          :label="t('assets.addToAsset')"
          :disabled="saving"
        />
      </UDropdownMenu>
      <UButton
        icon="i-lucide-package-plus"
        :label="`${t('assets.saveAsAsset')} (${n(chosen.length)})`"
        :loading="saving"
        @click="save()"
      />
    </template>
  </UModal>
</template>

<style scoped>
.content-scan-mono {
  font-family: var(--content-font-family, monospace);
}
</style>
