<script setup lang="ts">
import { computed, nextTick, ref, useId, useTemplateRef } from 'vue'
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import UFormField from '@nuxt/ui/components/FormField.vue'
import UInput from '@nuxt/ui/components/Input.vue'
import USelect from '@nuxt/ui/components/Select.vue'
import { accessTokenDays, accessTokenNameMax } from '../../../../shared/access-tokens'
import { write } from '../../api/api'
import { copyText } from '../../composables/clipboard'
import { useSubmit } from '../../composables/submit'
import UModal from '../CanvasModal.vue'
import EasedHeight from '../EasedHeight.vue'
import ErrorAlert from '../ErrorAlert.vue'
import ToolTransition from '../ToolTransition.vue'

// Makes a personal access token, then shows it for the only time.
const emit = defineEmits<{ close: [] }>()
const { t } = useI18n()
const formId = useId()
const noteId = useId()
const { busy, error, run } = useSubmit()
const name = ref('')
const days = ref<number>(accessTokenDays[0])
// A drop-down's value cannot be null: no days here is a token that never ends.
const expiries = computed(() =>
  accessTokenDays.map((value) => ({
    value: value ?? 0,
    label: value ? t('account.token.days', { count: value }) : t('account.token.noExpiry'),
  })),
)
const token = ref('')
const copyButton = useTemplateRef('copyButton')
const ready = computed(() => !!name.value.trim())
const create = () =>
  run(async () => {
    const created = await write<{ token: string }>('/api/access-tokens', 'POST', {
      name: name.value.trim(),
      days: days.value || null,
    })
    token.value = created.token
    await nextTick()
    copyButton.value?.$el.focus()
  })
</script>

<template>
  <UModal
    :title="t('account.token.create')"
    :dismissible="!busy && !token"
    :close="{ disabled: busy }"
    :ui="{
      content: '[--dialog-width:28rem]',
      body: 'p-0 sm:p-0',
      footer: 'relative',
    }"
  >
    <template #body>
      <EasedHeight>
        <div v-if="token" class="grid grid-cols-1 gap-2 p-4 sm:p-6">
          <div class="flex min-w-0 gap-2">
            <UInput
              :model-value="token"
              :aria-label="t('account.token.value')"
              readonly
              class="min-w-0 flex-1"
              :ui="{ base: 'text-ellipsis' }"
            />
            <UButton
              ref="copyButton"
              icon="i-lucide-copy"
              color="neutral"
              variant="outline"
              :aria-label="t('common.copy')"
              :aria-describedby="noteId"
              :title="t('common.copy')"
              @click="copyText(token)"
            />
          </div>
          <p :id="noteId" class="text-xs text-muted">{{ t('account.token.once') }}</p>
        </div>
        <form
          v-else
          :id="formId"
          class="flex flex-col gap-4 p-4 sm:p-6"
          @submit.prevent="ready && create()"
        >
          <UFormField :label="t('account.token.name')" required>
            <UInput
              v-model="name"
              name="tokenName"
              autocomplete="off"
              autofocus
              :maxlength="accessTokenNameMax"
              class="w-full"
              :disabled="busy"
            />
          </UFormField>
          <UFormField :label="t('account.token.expiry')">
            <USelect
              v-model="days"
              :items="expiries"
              color="neutral"
              class="w-full"
              :disabled="busy"
            />
          </UFormField>
          <ErrorAlert :message="error" />
        </form>
      </EasedHeight>
    </template>
    <template #footer>
      <ToolTransition fade>
        <UButton v-if="token" key="done" @click="emit('close')">{{ t('common.done') }}</UButton>
        <template v-else>
          <UButton
            key="cancel"
            color="neutral"
            variant="outline"
            :disabled="busy"
            @click="emit('close')"
          >
            {{ t('common.cancel') }}
          </UButton>
          <UButton key="create" type="submit" :form="formId" :loading="busy" :disabled="!ready">
            {{ t('account.token.submit') }}
          </UButton>
        </template>
      </ToolTransition>
    </template>
  </UModal>
</template>
