<script setup lang="ts">
import { computed, reactive, useId } from 'vue'
import { useFileDialog } from '@vueuse/core'
import { useI18n } from 'vue-i18n'
import { useOverlay } from '@nuxt/ui/composables/useOverlay'
import UAvatar from '@nuxt/ui/components/Avatar.vue'
import UButton from '@nuxt/ui/components/Button.vue'
import UColorPicker from '@nuxt/ui/components/ColorPicker.vue'
import UPopover from '@nuxt/ui/components/Popover.vue'
import UFormField from '@nuxt/ui/components/FormField.vue'
import UInput from '@nuxt/ui/components/Input.vue'
import UIcon from '@nuxt/ui/components/Icon.vue'
import UModal from '../CanvasModal.vue'
import AvatarCropDialog from './AvatarCropDialog.vue'
import {
  avatarColors,
  devicePresets,
  deviceSettings,
  presetAvatar,
} from '../../composables/workspace/device'
import { notify } from '../../composables/notify'

const emit = defineEmits<{ close: [] }>()
const { t } = useI18n()
const form = useId()
const draft = reactive({ ...deviceSettings.value })
const overlay = useOverlay()
const choices = computed(() => (draft.photo ? [...devicePresets, 'photo'] : devicePresets))
const previews = computed(() =>
  Object.fromEntries(
    choices.value.map((key) => [
      key,
      key === 'photo' ? draft.photo : presetAvatar(key, draft.name, draft.color),
    ]),
  ),
)
const customColor = computed(() => !avatarColors.includes(draft.color))

function save() {
  if (!draft.name.trim()) return
  deviceSettings.value = {
    ...draft,
    name: draft.name.trim(),
    avatar: draft.preset === 'photo' ? '' : previews.value[draft.preset],
  }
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
  if (file.size > 8 * 1024 * 1024) return notify.error(t('settings.deviceError'))
  const photo = await overlay.create(AvatarCropDialog, { destroyOnClose: true }).open({ file })
  if (photo) {
    draft.photo = photo
    draft.preset = 'photo'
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
          class="relative self-center rounded-full p-0 hover:ring-2 hover:ring-primary/40"
          :title="t('settings.uploadAvatar')"
          :aria-label="t('settings.uploadAvatar')"
          @click="picker.open()"
        >
          <UAvatar :src="previews[draft.preset]" :alt="draft.name" class="size-24" />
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
            :aria-pressed="draft.preset === key"
            color="neutral"
            variant="ghost"
            class="rounded-full p-0 ring-offset-2 ring-offset-default hover:ring aria-pressed:ring-2 aria-pressed:ring-primary"
            @click="draft.preset = key"
          >
            <UAvatar :src="previews[key]" :alt="t('settings.avatar.' + key)" />
          </UButton>
        </div>
        <div
          v-if="draft.preset !== 'photo'"
          role="group"
          :aria-label="t('settings.avatarColor')"
          class="flex flex-wrap justify-center gap-1"
        >
          <UButton
            v-for="color in avatarColors"
            :key="color"
            color="neutral"
            variant="ghost"
            class="size-8 justify-center rounded-full p-0"
            :title="color"
            :aria-label="color"
            :aria-pressed="draft.color === color"
            @click="draft.color = color"
          >
            <span
              class="size-5 rounded-full ring-offset-2 ring-offset-default"
              :class="draft.color === color && 'ring-2 ring-primary'"
              :style="{ background: color }"
            />
          </UButton>
          <UPopover :content="{ align: 'end' }" :ui="{ content: 'p-3' }">
            <UButton
              icon="i-lucide-palette"
              color="neutral"
              variant="ghost"
              class="size-8 justify-center rounded-full p-0"
              :class="customColor && 'ring-2 ring-primary'"
              :title="t('settings.customColor')"
              :aria-label="t('settings.customColor')"
            />
            <template #content>
              <UColorPicker v-model="draft.color" />
            </template>
          </UPopover>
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
      <UButton type="submit" :form="form" :disabled="!draft.name.trim()">
        {{ t('common.save') }}
      </UButton>
    </template>
  </UModal>
</template>
