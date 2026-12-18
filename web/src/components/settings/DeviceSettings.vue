<script setup lang="ts">
import { computed, reactive, ref, useId } from 'vue'
import { useFileDialog } from '@vueuse/core'
import { useI18n } from 'vue-i18n'
import UAvatar from '@nuxt/ui/components/Avatar.vue'
import UButton from '@nuxt/ui/components/Button.vue'
import UFormField from '@nuxt/ui/components/FormField.vue'
import UInput from '@nuxt/ui/components/Input.vue'
import UIcon from '@nuxt/ui/components/Icon.vue'
import UModal from '../CanvasModal.vue'
import {
  avatarProps,
  device,
  selectedAvatar,
  devicePresets,
} from '../../composables/workspace/presence'
import { notify } from '../../composables/notify'

const emit = defineEmits<{ close: [] }>()
const { t } = useI18n()
const form = useId()
const draft = reactive({ ...device.value })
const reading = ref(false)
const choices = computed(() => (draft.photo ? [...devicePresets, 'photo'] : devicePresets))
function save() {
  if (!draft.name.trim() || reading.value) return
  device.value = { ...draft, name: draft.name.trim() }
  emit('close')
}

const picker = useFileDialog({
  multiple: false,
  reset: true,
  accept: 'image/png,image/webp,image/jpeg',
})
picker.onChange(async (files) => {
  const file = files?.[0]
  if (!file) return
  reading.value = true
  try {
    if (file.size > 8 * 1024 * 1024) throw new Error()
    const image = await createImageBitmap(file)
    const surface = document.createElement('canvas')
    surface.width = surface.height = 64
    const size = Math.min(image.width, image.height)
    surface
      .getContext('2d')!
      .drawImage(
        image,
        (image.width - size) / 2,
        (image.height - size) / 2,
        size,
        size,
        0,
        0,
        64,
        64,
      )
    image.close()
    draft.photo = surface.toDataURL('image/webp', 0.85)
    draft.avatar = 'photo'
  } catch {
    notify.error(t('settings.deviceError'))
  } finally {
    reading.value = false
  }
})
</script>

<template>
  <UModal :title="t('settings.deviceSettings')" :ui="{ content: '[--dialog-width:360px]' }">
    <template #body>
      <form :id="form" class="flex flex-col gap-4" @submit.prevent="save">
        <UButton
          color="neutral"
          variant="ghost"
          class="relative self-center rounded-full p-0"
          :title="t('settings.uploadAvatar')"
          :aria-label="t('settings.uploadAvatar')"
          :disabled="reading"
          @click="picker.open()"
        >
          <UAvatar
            v-bind="avatarProps(draft.name, selectedAvatar(draft))"
            color="primary"
            class="size-24 text-5xl ring ring-primary/25"
          />
          <span
            class="absolute end-0 bottom-0 flex size-[22px] items-center justify-center rounded-full bg-default ring ring-default"
          >
            <UIcon name="i-lucide-upload" class="size-3.5" />
          </span>
        </UButton>
        <div class="flex flex-wrap justify-center gap-2">
          <UButton
            v-for="key in choices"
            :key="key"
            :aria-label="t('settings.avatar.' + key)"
            :title="t('settings.avatar.' + key)"
            :aria-pressed="draft.avatar === key"
            :disabled="reading"
            color="neutral"
            variant="ghost"
            class="rounded-full p-0 aria-pressed:ring-2 aria-pressed:ring-primary"
            @click="draft.avatar = key"
          >
            <UAvatar
              v-bind="avatarProps(draft.name, key === 'photo' ? draft.photo : key)"
              :color="draft.avatar === key ? 'primary' : 'neutral'"
            />
          </UButton>
        </div>
        <UFormField :label="t('settings.deviceName')" :help="t('settings.deviceHint')">
          <UInput v-model="draft.name" maxlength="48" autocomplete="off" class="w-full" />
        </UFormField>
      </form>
    </template>
    <template #footer>
      <UButton color="neutral" variant="outline" @click="emit('close')">
        {{ t('common.cancel') }}
      </UButton>
      <UButton type="submit" :form="form" :disabled="!draft.name.trim() || reading">
        {{ t('common.save') }}
      </UButton>
    </template>
  </UModal>
</template>
