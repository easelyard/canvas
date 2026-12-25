<script setup lang="ts">
import { onBeforeUnmount, ref, useTemplateRef } from 'vue'
import { watchOnce } from '@vueuse/core'
import { usePreviewVisibility } from '../../composables/files/preview-visibility'
import { useI18n } from 'vue-i18n'
import { apiFetch, uuid } from '../../api/api'
import { officeBytes, officeLimit } from '../../utils/files/office'
import PreviewStatus from './PreviewStatus.vue'
import frame from './office-frame.html?raw'

const { filename, size, path } = defineProps<{
  path: string
  filename: string
  size: number
  readOnly?: boolean
  tabindex?: number
}>()
const emit = defineEmits<{ download: []; escape: []; step: [offset: -1 | 1] }>()
const { t } = useI18n()
const format = filename.split('.').pop()!.toLowerCase()
const host = useTemplateRef<HTMLElement>('host')
const source = ref('')
const tooLarge = size > officeLimit
const state = ref<'loading' | 'ready' | 'failed'>(tooLarge ? 'failed' : 'loading')
const controller = new AbortController()
const channel = new MessageChannel()
let bytes: ArrayBuffer
let timeout: ReturnType<typeof setTimeout>

// Only the bundled scripts run in the opaque frame. The document travels separately, as bytes.
async function load() {
  const renderer =
    format === 'docx'
      ? import('@vue-office/docx/lib/index.js?raw')
      : format === 'pptx'
        ? import('@vue-office/pptx/lib/index.js?raw')
        : import('@vue-office/excel/lib/index.js?raw')
  const [vue, demi, library, css, response] = await Promise.all([
    import('vue/dist/vue.runtime.global.prod.js?raw'),
    import('vue-demi/lib/index.iife.js?raw'),
    renderer,
    format.startsWith('xls') ? import('@vue-office/excel/lib/index.css?raw') : undefined,
    apiFetch(path, { signal: controller.signal }),
  ])
  if (!response.ok || Number(response.headers.get('content-length')) > officeLimit)
    throw new Error()
  const data = await response.arrayBuffer()
  if (controller.signal.aborted || data.byteLength > officeLimit) return fail()
  bytes = officeBytes(data, format)
  const nonce = uuid()
  const scripts = [vue, demi, library]
    .map((module) => `<script nonce="${nonce}">${module.default}<\/script>`)
    .join('')
  source.value = frame.replaceAll('NONCE', nonce) + `<style>${css?.default ?? ''}</style>` + scripts
  timeout = setTimeout(fail, 30_000)
}

function fail() {
  state.value = 'failed'
  controller.abort()
  channel.port1.close()
}

function render(event: Event) {
  const target = (event.target as HTMLIFrameElement).contentWindow
  if (!target || controller.signal.aborted) return
  channel.port1.onmessage = ({ data }) => {
    if (data === 'Escape') return emit('escape')
    if (data === 'ArrowLeft' || data === 'ArrowRight')
      return emit('step', data === 'ArrowLeft' ? -1 : 1)
    clearTimeout(timeout)
    if (data === true) state.value = 'ready'
    else fail()
  }
  target.postMessage({ format, bytes }, '*', [bytes, channel.port2])
}

watchOnce(usePreviewVisibility(host, { once: true }), () => {
  if (!tooLarge) void load().catch(fail)
})
onBeforeUnmount(() => {
  controller.abort()
  clearTimeout(timeout)
  channel.port1.close()
})
</script>
<template>
  <div ref="host" class="relative size-full min-h-0 min-w-0">
    <iframe
      v-if="source && state !== 'failed'"
      class="office-preview size-full border-0"
      :title="filename"
      :tabindex="tabindex"
      :srcdoc="source"
      sandbox="allow-scripts"
      referrerpolicy="no-referrer"
      @load.once="render"
    />
    <PreviewStatus
      v-if="state !== 'ready'"
      overlay
      cover
      :loading="state === 'loading'"
      :message="tooLarge ? t('panels.preview.officeTooLarge') : undefined"
      :download="readOnly || state === 'loading' ? undefined : t('panels.file.downloadOriginal')"
      @download="$emit('download')"
    />
  </div>
</template>
