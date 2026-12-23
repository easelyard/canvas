<script setup lang="ts">
import { computed, ref } from 'vue'
import { DialogTitle } from 'reka-ui'
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import UDropdownMenu, { type DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue'
import UIcon from '@nuxt/ui/components/Icon.vue'
import UTheme from '@nuxt/ui/components/Theme.vue'
import { downloadPreviewCount, type DownloadPreview } from '../../composables/files/downloads'
import { useHeaderCapacity } from '../../composables/header-capacity'
import { useMobileLayout } from '../../composables/mobile-layout'
import { usePointerDismiss } from '../../composables/pointer-dismiss'
import CardHeader from '../canvas/CardHeader.vue'
import ToolTransition from '../ToolTransition.vue'
import FileIcon from './FileIcon.vue'
import FileStepper from './FileStepper.vue'
import TextPreviewActions from './TextPreviewActions.vue'

// The preview dialog's header: what shows, how many files wait after it, and what can be done with
// it. A compact header moves the tools it has no room for into its menu.
const props = defineProps<{
  preview: DownloadPreview
  /** Shortcuts for the text shown, each named by its `slot`. */
  tools: DropdownMenuItem[]
  /** What else can be done: buttons, or items of a compact header's menu. */
  more: DropdownMenuItem[]
  /** Where the file stands among the `count` beside it. */
  position: number
  count: number
  compact: boolean
  /** The dialog waits for the file's size: only the wait shows. */
  preparing: boolean
}>()
const expanded = defineModel<boolean>('expanded', { required: true })
const emit = defineEmits<{ step: [offset: -1 | 1]; download: []; close: [] }>()
const { t, n } = useI18n()
const mobile = useMobileLayout()
const menuOpen = ref(false)
const menuTrigger = ref<InstanceType<typeof UButton>>()
const menuDismiss = usePointerDismiss(menuOpen, menuTrigger)
const actions = ref<HTMLElement>()
const showShortcut = useHeaderCapacity(actions, {
  touch: () => props.compact,
  shortcuts: () => ['download', ...props.tools.map((item) => item.slot!)],
})
const menuItems = computed<DropdownMenuItem[]>(() => [
  ...props.tools.filter((item) => !showShortcut(item.slot!)),
  ...(showShortcut('download')
    ? []
    : [
        {
          label: t('panels.file.download'),
          icon: 'i-lucide-download',
          onSelect: () => emit('download'),
        },
      ]),
  ...props.more,
  {
    label: t(expanded.value ? 'panels.preview.exitFullscreen' : 'panels.preview.fullscreen'),
    icon: expanded.value ? 'i-lucide-minimize' : 'i-lucide-maximize',
    onSelect: () => (expanded.value = !expanded.value),
  },
  ...(expanded.value
    ? [{ label: t('panels.preview.close'), icon: 'i-lucide-x', onSelect: () => emit('close') }]
    : []),
])
</script>

<template>
  <CardHeader
    class="download-preview-header"
    :class="{ preparing }"
    :split="compact"
    :edge="compact && expanded"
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
        v-if="preview.kind === 'site'"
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
              class: compact ? 'touch-target flex-none' : undefined,
            },
          }"
        >
          <ToolTransition :still="compact">
            <template v-for="{ slot } in tools" :key="slot">
              <TextPreviewActions v-if="showShortcut(slot!)" :items="tools" :only="slot" />
            </template>
          </ToolTransition>
          <template v-if="!compact && !preparing">
            <UButton
              v-for="item in more"
              :key="item.label"
              :icon="item.icon"
              :aria-label="item.label"
              :title="item.label"
              @click="item.onSelect"
            />
          </template>
          <FileStepper
            v-if="!compact && count > 1 && !preparing"
            :position="position"
            :count="count"
            @step="emit('step', $event)"
          />
          <UButton
            v-if="!preparing && showShortcut('download')"
            class="download-preview-download"
            icon="i-lucide-download"
            :aria-label="t('panels.file.download')"
            :title="t('panels.file.download')"
            @click="emit('download')"
          />
          <UDropdownMenu
            v-if="compact && !preparing"
            v-model:open="menuOpen"
            :modal="false"
            :items="menuItems"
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
            @click="mobile && expanded ? (expanded = false) : emit('close')"
          />
        </UTheme>
      </div>
    </template>
  </CardHeader>
</template>

<style scoped>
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
.split .download-preview-title {
  padding-inline: 0.75rem 0.5rem;
}
/* A touch header's actions fill its trailing half, which decides how many commands show. */
.split .download-preview-actions {
  flex: 1 1 auto;
  gap: 0;
  min-width: 0;
  justify-content: flex-end;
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
/* While the file's size is awaited, the label says what is happening; actions keep their width. */
.preparing {
  border: 0;
}
.preparing .download-preview-actions {
  flex: none;
}
</style>
