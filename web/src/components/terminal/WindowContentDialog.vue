<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import UAlert from '@nuxt/ui/components/Alert.vue'
import UButton from '@nuxt/ui/components/Button.vue'
import UDropdownMenu, { type DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue'
import UIcon from '@nuxt/ui/components/Icon.vue'
import type { AssetView } from '../../../../shared/assets'
import { api, ApiError } from '../../api/api'
import { useAssetOrder, useAssetPage, useAssets } from '../../composables/files/assets'
import { confirmAssetReplace } from '../../composables/files/dialogs'
import { notify } from '../../composables/notify'
import { windowPath } from '../../composables/terminal/terminal-files'
import { useWindowScan } from '../../composables/terminal/window-scan'
import UModal from '../CanvasModal.vue'
import ScanItem from './ScanItem.vue'

const props = defineProps<{ target: { terminalId: string; name: string } }>()
const emit = defineEmits<{ close: [] }>()
const { t, n } = useI18n()
const { scanned, panes, loading, opening, failure, fail, scan, openFile, openLink } = useWindowScan(
  props.target,
  () => emit('close'),
)
const assets = useAssets()
/** Files chosen to keep as one Asset; Assets of this window can take them too. */
const chosen = ref<string[]>([])
const saving = ref(false)
const addOpen = ref(false)
const busy = computed(() => loading.value || !!opening.value || saving.value)
// The window's latest Assets, offered while files are chosen.
const order = useAssetOrder()
const { result: windowAssets } = useAssetPage(() =>
  chosen.value.length
    ? {
        order: order.value,
        size: 100,
        page: 1,
        window: { terminalId: props.target.terminalId },
      }
    : undefined,
)
const addItems = computed<DropdownMenuItem[]>(() =>
  (windowAssets.value?.items ?? []).map((asset) => ({
    label: asset.name,
    onSelect: () => void save(asset),
  })),
)
let closed = false
onBeforeUnmount(() => (closed = true))

function refresh() {
  chosen.value = []
  void scan()
}
/** Keeps the chosen files as one new Asset of this window, or adds them to `to`. */
async function save(to?: AssetView, replace = false): Promise<void> {
  if (saving.value || !chosen.value.length) return
  saving.value = true
  failure.value = undefined
  let conflicts: string[] | undefined
  try {
    const kept = await api<AssetView>(`${windowPath(props.target)}/files/save`, {
      method: 'POST',
      body: JSON.stringify({ paths: chosen.value, to: to?.id, replace: replace || undefined }),
    })
    chosen.value = []
    notify.success(t('assets.saved'), { description: kept.name })
  } catch (reason) {
    if (reason instanceof ApiError) conflicts = (reason.body as { paths?: string[] })?.paths
    if (!to || !conflicts) fail(reason, () => save(to, replace))
  } finally {
    saving.value = false
  }
  if (to && conflicts && !closed && (await confirmAssetReplace(conflicts)) && !closed)
    await save(to, true)
}
const modalContent = {
  onCloseAutoFocus: (event: Event) => event.preventDefault(),
  onEscapeKeyDown: (event: Event) => event.stopPropagation(),
}
</script>

<template>
  <UModal
    open
    :transition="false"
    :title="t('panels.scan.title')"
    :description="target.name"
    :content="modalContent"
    :ui="{
      content: 'content-scan-modal [--dialog-width:38.75rem]',
      wrapper: 'min-w-0 flex-1',
      description: 'truncate',
      close: 'static',
      body: 'py-0 sm:py-0',
    }"
    @update:open="emit('close')"
  >
    <template #actions>
      <UButton
        color="neutral"
        variant="ghost"
        square
        icon="i-lucide-refresh-cw"
        :disabled="busy"
        :aria-label="t('panels.scan.refresh')"
        :title="t('panels.scan.refresh')"
        @click="refresh"
      />
    </template>
    <template #body>
      <UAlert
        v-if="failure"
        color="error"
        variant="subtle"
        :title="failure.message"
        :actions="[
          {
            label: t('common.retry'),
            color: 'neutral',
            variant: 'outline',
            disabled: busy,
            onClick: failure.retry,
          },
        ]"
        role="alert"
        class="my-3 [overflow-wrap:anywhere]"
      />
      <div
        v-if="loading || (scanned && !panes.length)"
        class="flex min-h-32 items-center justify-center gap-2 text-center text-sm text-muted"
        role="status"
      >
        <UIcon
          v-if="loading"
          name="i-lucide-loader-circle"
          class="spinner size-3.5 shrink-0 motion-safe:animate-spin"
        />
        {{
          loading
            ? t('common.loading')
            : scanned?.incomplete
              ? t('panels.scan.incomplete')
              : t('panels.scan.empty')
        }}
      </div>
      <section
        v-for="pane in panes"
        :key="pane.id"
        class="content-scan-pane border-default py-2 not-first:border-t"
        :data-scan-pane="pane.id"
      >
        <header class="flex min-w-0 items-center gap-3 pt-1 pb-1.5 text-xs text-muted">
          <strong class="max-w-[45%] flex-none truncate font-medium text-toned">
            {{ pane.name || t('terminal.pane', { name: pane.id.split(':').at(-1) || pane.id }) }}
          </strong>
          <span
            v-if="pane.cwd"
            class="font-(family-name:--content-font-family) min-w-0 truncate"
            :title="pane.cwd"
          >
            {{ pane.cwd }}
          </span>
        </header>
        <ScanItem
          v-for="item in pane.items"
          :key="item.id"
          v-model:chosen="chosen"
          :item="item"
          :opening="opening === item.id"
          :disabled="!!opening"
          :selectable="assets.enabled.value"
          @open-file="openFile"
          @open-link="openLink"
        />
      </section>
      <p v-if="scanned?.truncated" class="m-0 border-t border-default py-2 text-xs text-muted">
        {{ t('panels.scan.truncated') }}
      </p>
      <p
        v-if="panes.length && scanned?.incomplete"
        class="m-0 border-t border-default py-2 text-xs text-muted"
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
