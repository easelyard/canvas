<script setup lang="ts">
import { onBeforeUnmount, ref, useTemplateRef, watch } from 'vue'
import { useDark, watchOnce } from '@vueuse/core'
import type { Viewer } from '@easelyard/folio/viewer'
import { useI18n } from 'vue-i18n'
import { apiFetch } from '../../api/api'
import { usePreviewVisibility } from '../../composables/files/preview-visibility'
import PreviewStatus from './PreviewStatus.vue'

const officeLimit = 50 * 1024 * 1024

const { filename, size, path, readOnly, tabindex } = defineProps<{
  path: string
  filename: string
  size: number
  readOnly?: boolean
  tabindex?: number
}>()
const emit = defineEmits<{ download: []; escape: []; step: [offset: -1 | 1] }>()
const { t, locale } = useI18n()
const dark = useDark()
const host = useTemplateRef<HTMLElement>('host')
const stage = useTemplateRef<HTMLElement>('stage')
const tooLarge = size > officeLimit
const state = ref<'loading' | 'ready' | 'failed'>(tooLarge ? 'failed' : 'loading')
const reason = ref<string>()
let controller = new AbortController()
let viewer: Viewer | undefined
let unmounted = false

function syncTabIndex(value: number | undefined) {
  const iframe = stage.value?.querySelector('iframe')
  if (!iframe) return
  if (value == null) iframe.removeAttribute('tabindex')
  else iframe.tabIndex = value
}

async function fetchDocument(signal: AbortSignal) {
  const response = await apiFetch(path, { signal })
  if (!response.ok || Number(response.headers.get('content-length')) > officeLimit)
    throw new Error()
  const data = await response.arrayBuffer()
  if (data.byteLength > officeLimit) throw new Error()
  return data
}

function handleFailure(error: unknown) {
  viewer?.destroy()
  viewer = undefined
  reason.value = error instanceof Error && error.message ? error.message : undefined
  state.value = 'failed'
}

async function load() {
  controller.abort()
  const current = new AbortController()
  controller = current
  viewer?.destroy()
  viewer = undefined
  state.value = 'loading'
  reason.value = undefined
  try {
    const [{ createViewer }, data] = await Promise.all([
      import('@easelyard/folio/viewer'),
      fetchDocument(current.signal),
    ])
    if (current.signal.aborted || unmounted || !stage.value) return
    const instance = createViewer(stage.value, {
      theme: dark.value ? 'dark' : 'light',
      language: locale.value.startsWith('zh') ? 'zh' : 'en',
      tabIndex: tabindex,
      onEscape: () => emit('escape'),
      onStep: (offset) => emit('step', offset),
      onPrompt: (waiting) => {
        if (viewer !== instance || state.value === 'failed') return
        if (waiting) state.value = 'ready'
      },
    })
    viewer = instance
    await instance.open({ data, filename }, { maxBytes: officeLimit })
    if (current.signal.aborted || viewer !== instance) return
    state.value = 'ready'
  } catch (error) {
    if (!current.signal.aborted && !unmounted) handleFailure(error)
  }
}

watch(dark, (value) => {
  viewer?.setTheme(value ? 'dark' : 'light')
})
watch(() => tabindex, syncTabIndex)
watchOnce(usePreviewVisibility(host, { once: true }), () => {
  if (!tooLarge) void load()
})
onBeforeUnmount(() => {
  unmounted = true
  controller.abort()
  viewer?.destroy()
  viewer = undefined
})
</script>
<template>
  <div ref="host" class="office-preview relative size-full min-h-0 min-w-0">
    <div v-show="state !== 'failed'" ref="stage" class="size-full" />
    <PreviewStatus
      v-if="state === 'loading' || state === 'failed'"
      overlay
      cover
      :loading="state === 'loading'"
      :message="tooLarge ? t('panels.preview.officeTooLarge') : reason"
      :download="readOnly || state === 'loading' ? undefined : t('panels.file.downloadOriginal')"
      @download="$emit('download')"
    />
  </div>
</template>
