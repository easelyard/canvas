<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import UCheckbox from '@nuxt/ui/components/Checkbox.vue'
import UIcon from '@nuxt/ui/components/Icon.vue'
import type { WindowContentItem } from '../../../../shared/window-content'
import { copyText } from '../../composables/clipboard'
import { useMobileLayout } from '../../composables/mobile-layout'
import { filePreview } from '../../utils/files/file-preview'
import { publicWebUrl } from '../../utils/terminal/terminal-links'
import FileIcon from '../files/FileIcon.vue'

// One file or link found on a window's screen.
const props = defineProps<{
  item: WindowContentItem
  opening: boolean
  /** One of the items is being opened. */
  disabled: boolean
  selectable: boolean
}>()
const emit = defineEmits<{
  openFile: [item: Extract<WindowContentItem, { kind: 'file' }>, download: boolean]
  openLink: [item: Extract<WindowContentItem, { kind: 'link' }>]
}>()
/** The paths of the files chosen in the whole scan. */
const chosen = defineModel<string[]>('chosen', { required: true })
const { t } = useI18n()
const touch = useMobileLayout()
/** A file's name; the path below it says the rest. */
const name = computed(() => props.item.label.split('/').filter(Boolean).at(-1) || props.item.label)
/** A public link opens in the browser; any other goes through the window's connection. */
const href = computed(() => (props.item.kind === 'link' ? publicWebUrl(props.item.url) : undefined))
const copyLabel = computed(() =>
  t(props.item.kind === 'file' ? 'panels.scan.copyPath' : 'panels.scan.copyLink'),
)
function toggle(path: string) {
  chosen.value = chosen.value.includes(path)
    ? chosen.value.filter((other) => other !== path)
    : [...chosen.value, path]
}
function copy() {
  const { item } = props
  void copyText(item.kind === 'link' ? item.url : item.path || item.label)
}
</script>

<template>
  <div
    class="content-scan-item grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2"
    :data-scan-item="item.id"
    :data-item-kind="item.kind"
    :aria-busy="opening"
  >
    <template v-if="item.kind === 'file'">
      <div class="flex items-center gap-2">
        <UCheckbox
          v-if="item.path && selectable"
          :model-value="chosen.includes(item.path)"
          :aria-label="name"
          @update:model-value="toggle(item.path)"
        />
        <UIcon
          v-if="opening"
          name="i-lucide-loader-circle"
          class="size-4 shrink-0 motion-safe:animate-spin"
        />
        <FileIcon v-else :name="name" />
      </div>
      <span class="min-w-0 py-1.5" :title="item.path || item.label">
        <span
          class="font-(family-name:--content-font-family) block truncate text-sm text-highlighted"
        >
          {{ name }}
        </span>
        <span v-if="item.path !== name" class="block truncate text-xs text-muted">
          {{ item.path || t('panels.scan.unresolved') }}
        </span>
      </span>
    </template>
    <UButton
      v-else
      color="neutral"
      variant="ghost"
      icon="i-lucide-globe"
      class="content-scan-open col-span-2 min-w-0 justify-start gap-2 px-0 text-left font-normal"
      :href="href"
      :target="href ? '_blank' : undefined"
      :rel="href ? 'noopener noreferrer' : undefined"
      :loading="opening"
      :disabled="!href && disabled"
      :title="item.url"
      @click="href ? undefined : emit('openLink', item)"
    >
      <span class="min-w-0 flex-1">
        <span
          class="font-(family-name:--content-font-family) block truncate text-sm text-highlighted"
        >
          {{ item.label }}
        </span>
        <span v-if="!href || item.url !== item.label" class="block truncate text-xs text-muted">
          {{ href ? item.url : t('urls.open') }}
        </span>
      </span>
    </UButton>
    <UButton
      color="neutral"
      variant="ghost"
      square
      icon="i-lucide-copy"
      :class="touch && 'touch-target'"
      :aria-label="copyLabel"
      :title="copyLabel"
      @click="copy"
    />
    <div
      v-if="item.kind === 'file' && item.path"
      class="col-span-2 col-start-2 flex flex-wrap gap-1 pb-1.5"
    >
      <UButton
        v-if="filePreview({ filename: item.path }) !== 'file'"
        color="neutral"
        variant="ghost"
        size="xs"
        icon="i-lucide-eye"
        :label="t('panels.scan.preview')"
        :disabled="disabled"
        @click="emit('openFile', item, false)"
      />
      <UButton
        color="neutral"
        variant="ghost"
        size="xs"
        icon="i-lucide-download"
        :label="t('panels.file.download')"
        :disabled="disabled"
        @click="emit('openFile', item, true)"
      />
    </div>
  </div>
</template>
