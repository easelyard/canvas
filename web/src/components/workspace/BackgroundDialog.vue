<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import ErrorAlert from '../ErrorAlert.vue'
import UModal from '../CanvasModal.vue'
import UButton from '@nuxt/ui/components/Button.vue'
import UFormField from '@nuxt/ui/components/FormField.vue'
import UIcon from '@nuxt/ui/components/Icon.vue'
import USlider from '@nuxt/ui/components/Slider.vue'
import { isSystemCanvas } from '../../../../shared/system-canvases'
import { api, segment, write } from '../../api/api'
import { notify } from '../../composables/notify'
import { useSubmit } from '../../composables/submit'
import { useBackgroundUrl } from '../../composables/workspace/backgrounds'
import { useWorkspaceStore } from '../../stores/workspace'

// The background of one canvas, a system canvas included.
const props = defineProps<{ canvasId: string }>()
const emit = defineEmits<{ close: [] }>()
const { t, n } = useI18n()
const workspace = useWorkspaceStore()
const { busy, error, run } = useSubmit()
const canvas = computed(() => workspace.canvases.find((canvas) => canvas.id === props.canvasId))
const background = computed(() =>
  isSystemCanvas(props.canvasId)
    ? workspace.systemBackgrounds[props.canvasId]
    : canvas.value?.background,
)
const picker = useTemplateRef('picker')
const chooseButton = useTemplateRef('chooseButton')
const file = shallowRef<File>()
const objectUrl = ref('')
const removed = ref(false)
const opacity = ref(background.value?.opacity ?? 0.35)
const inspecting = ref(false)
let selection = 0
const { url: backgroundUrl } = useBackgroundUrl(() => background.value?.url)
const preview = computed(() => (removed.value ? '' : objectUrl.value || backgroundUrl.value))
const opacityLabel = computed(() =>
  n(opacity.value, { style: 'percent', maximumFractionDigits: 0 }),
)
const changed = computed(
  () =>
    !!file.value ||
    (!!background.value && (removed.value || opacity.value !== background.value.opacity)),
)
// A peer deleted the canvas whose background is being edited.
watch(
  () => !isSystemCanvas(props.canvasId) && !canvas.value,
  (deleted) => {
    if (deleted) emit('close')
  },
)

function clearObjectUrl() {
  if (objectUrl.value) URL.revokeObjectURL(objectUrl.value)
  objectUrl.value = ''
}
async function chooseFile(event: Event) {
  const input = event.target as HTMLInputElement
  const chosen = input.files?.[0]
  input.value = ''
  if (!chosen) return
  const request = ++selection
  error.value = ''
  inspecting.value = false
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(chosen.type)) {
    error.value = t('panels.background.invalidType')
    return
  }
  inspecting.value = true
  const url = URL.createObjectURL(chosen)
  try {
    const image = new Image()
    image.src = url
    await image.decode()
    if (!image.naturalWidth || !image.naturalHeight) throw new Error()
    if (request !== selection) {
      URL.revokeObjectURL(url)
      return
    }
    clearObjectUrl()
    objectUrl.value = url
    file.value = chosen
    removed.value = false
  } catch {
    URL.revokeObjectURL(url)
    if (request === selection) error.value = t('panels.background.unreadable')
  } finally {
    if (request === selection) inspecting.value = false
  }
}
function remove() {
  selection++
  clearObjectUrl()
  file.value = undefined
  removed.value = true
  error.value = ''
  inspecting.value = false
}
async function save() {
  if (!changed.value || inspecting.value) return
  const path = `/api/canvases/${segment(props.canvasId)}/background`
  const saved = await run(async () => {
    if (file.value)
      await api(`${path}?opacity=${opacity.value}`, {
        method: 'PUT',
        headers: { 'Content-Type': file.value.type },
        body: file.value,
      })
    else if (removed.value) await write(path, 'DELETE')
    else await write(path, 'PATCH', { opacity: opacity.value })
    await workspace.sync().catch(notify.error)
  })
  if (saved) emit('close')
}
onBeforeUnmount(() => {
  selection++
  clearObjectUrl()
})
</script>

<template>
  <UModal
    :title="t('panels.background.title')"
    :dismissible="!busy"
    :close="{ disabled: busy }"
    :ui="{ content: 'background-modal [--dialog-width:30rem]' }"
    :content="{
      onOpenAutoFocus: (event: Event) => {
        event.preventDefault()
        chooseButton?.$el?.focus()
      },
    }"
  >
    <template #body>
      <div class="flex flex-col gap-4" :aria-busy="busy">
        <div class="background-preview" :class="{ 'has-image': preview }">
          <img
            v-if="preview"
            :src="preview"
            :style="{ opacity }"
            :alt="t('panels.background.preview')"
          />
          <UIcon v-else name="i-lucide-image" class="size-8" />
        </div>
        <input
          ref="picker"
          class="hidden"
          type="file"
          accept="image/png,image/jpeg,image/webp"
          tabindex="-1"
          :aria-label="t('panels.background.choose')"
          :disabled="busy"
          @change="chooseFile"
        />
        <div class="flex flex-wrap items-center gap-2">
          <UButton
            ref="chooseButton"
            color="neutral"
            variant="outline"
            size="sm"
            icon="i-lucide-image"
            :loading="inspecting"
            :disabled="busy"
            @click="picker?.click()"
          >
            {{ t(preview ? 'panels.background.change' : 'panels.background.choose') }}
          </UButton>
          <UButton
            v-if="preview"
            color="neutral"
            variant="ghost"
            size="sm"
            :disabled="busy || inspecting"
            @click="remove"
          >
            {{ t('panels.background.remove') }}
          </UButton>
          <span class="ms-auto text-xs text-dimmed">PNG / JPEG / WebP</span>
        </div>
        <UFormField v-if="preview" :label="t('panels.background.opacity')" :hint="opacityLabel">
          <USlider
            v-model="opacity"
            class="w-full"
            :min="0"
            :max="1"
            :step="0.05"
            size="sm"
            :disabled="busy"
            :aria-label="t('panels.background.opacityLabel')"
            :aria-valuetext="opacityLabel"
          />
        </UFormField>
        <ErrorAlert :message="error" />
      </div>
    </template>
    <template #footer>
      <UButton color="neutral" variant="outline" :disabled="busy" @click="emit('close')">
        {{ t('common.cancel') }}
      </UButton>
      <UButton :loading="busy" :disabled="!changed || inspecting" @click="save">
        {{ t('common.save') }}
      </UButton>
    </template>
  </UModal>
</template>

<style scoped>
.background-preview {
  position: relative;
  aspect-ratio: 16/9;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--ui-border-accented);
  border-radius: calc(var(--ui-radius) * 2);
  overflow: hidden;
  background: var(--ui-bg-muted) radial-gradient(var(--scene-dot) 1px, transparent 1px);
  background-size: 20px 20px;
  color: var(--ui-text-dimmed);
}
.background-preview.has-image {
  background-image: none;
}
.background-preview > img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
</style>
