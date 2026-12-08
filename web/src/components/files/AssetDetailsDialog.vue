<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import UAlert from '@nuxt/ui/components/Alert.vue'
import UButton from '@nuxt/ui/components/Button.vue'
import UInput from '@nuxt/ui/components/Input.vue'
import UTextarea from '@nuxt/ui/components/Textarea.vue'
import UModal from '../CanvasModal.vue'
import {
  MAX_ASSET_DESCRIPTION,
  MAX_ASSET_NAME,
  assetNameValue,
  type AssetView,
} from '../../../../shared/assets'
import { assetLabel, updateAsset } from '../../composables/files/assets'
import { useSubmit } from '../../composables/use-submit'

// What an Asset is called, and what it says about itself: the title every card, list and download
// says, and the words under it. A terminal names one with -n and describes it with -d; this is the
// same edit made here, so an Asset from before names can be called what it is.
const props = defineProps<{ asset: AssetView }>()
const emit = defineEmits<{ close: [saved?: boolean] }>()
const { t } = useI18n()
const name = ref(props.asset.name)
const description = ref(props.asset.description)
const nameValue = computed(() => assetNameValue(name.value))
const named = computed(() => nameValue.value !== undefined && nameValue.value !== props.asset.name)
const described = computed(() => description.value !== props.asset.description)
const { busy, error, run } = useSubmit()
async function submit() {
  const value = nameValue.value
  if (!value || (!named.value && !described.value)) return
  const saved = await run(() =>
    updateAsset(props.asset, {
      ...(named.value ? { name: value } : {}),
      ...(described.value ? { description: description.value } : {}),
    }),
  )
  if (saved) emit('close', true)
}
</script>

<template>
  <UModal
    :open="true"
    :title="t('assets.editDetails')"
    :description="assetLabel(asset)"
    :ui="{ content: '[--dialog-width:32rem]' }"
    @update:open="(value) => value || emit('close')"
  >
    <template #body>
      <form id="asset-details" class="flex flex-col gap-4" @submit.prevent="submit">
        <label class="flex flex-col gap-1.5">
          <span class="text-xs text-muted">{{ t('assets.nameLabel') }}</span>
          <UInput
            v-model="name"
            :maxlength="MAX_ASSET_NAME"
            :aria-label="t('assets.nameLabel')"
            class="w-full"
            @keydown.enter.prevent="submit"
          />
        </label>
        <label class="flex flex-col gap-1.5">
          <span class="text-xs text-muted">{{ t('assets.descriptionLabel') }}</span>
          <UTextarea
            v-model="description"
            :rows="3"
            :maxlength="MAX_ASSET_DESCRIPTION"
            :aria-label="t('assets.descriptionLabel')"
            class="w-full"
          />
        </label>
        <UAlert v-if="error" color="error" variant="subtle" :description="error" />
      </form>
    </template>
    <template #footer>
      <UButton
        color="neutral"
        variant="outline"
        :label="t('common.cancel')"
        @click="emit('close')"
      />
      <UButton
        type="submit"
        form="asset-details"
        :loading="busy"
        :disabled="!nameValue || (!named && !described)"
        :label="t('common.save')"
      />
    </template>
  </UModal>
</template>
