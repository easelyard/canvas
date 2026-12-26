<script setup lang="ts">
import { computed, ref, useId } from 'vue'
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import UInput from '@nuxt/ui/components/Input.vue'
import UFormField from '@nuxt/ui/components/FormField.vue'
import { isExpired, type AccessToken } from '../../../../shared/access-tokens'
import { api, ApiError, write } from '../../api/api'
import { useSubmit } from '../../composables/submit'
import { useSessionStore } from '../../stores/session'
import ErrorAlert from '../ErrorAlert.vue'
import TabbedModal from '../TabbedModal.vue'
import AccessTokens from './AccessTokens.vue'

// How this account signs in, and what reads it from outside a browser.
const { initialTab = 'login' } = defineProps<{ initialTab?: 'login' | 'integrations' }>()
/** Closes with `review-tokens` when a new password leaves access tokens that still work. */
const emit = defineEmits<{ close: [outcome?: 'review-tokens'] }>()
const session = useSessionStore()
const { busy, error, run } = useSubmit()
const { t } = useI18n()
const formId = useId()
const tab = ref<string>(initialTab)
const tabs = computed(() => [
  { label: t('account.login'), value: 'login', disabled: busy.value },
  { label: t('account.integrations'), value: 'integrations', disabled: busy.value },
])
const name = ref(session.username),
  currentPassword = ref(''),
  password = ref(''),
  confirmation = ref('')
const mismatch = computed(() => confirmation.value && password.value !== confirmation.value)
const ready = computed(
  () =>
    !!name.value.trim() &&
    !!currentPassword.value &&
    (!password.value || (password.value.length >= 8 && password.value === confirmation.value)) &&
    (name.value.trim() !== session.username || !!password.value),
)
async function save() {
  if (!ready.value) return
  let outcome: 'review-tokens' | undefined
  const saved = await run(async () => {
    try {
      const { username } = await write<{ username: string }>('/api/account', 'PATCH', {
        username: name.value.trim(),
        currentPassword: currentPassword.value,
        ...(password.value ? { password: password.value } : {}),
      })
      session.username = username
    } catch (reason) {
      const status = reason instanceof ApiError ? reason.status : undefined
      throw new Error(
        status === 403
          ? t('account.incorrectPassword')
          : status === 429
            ? t('common.tooManyAttempts')
            : t('account.saveFailed'),
        { cause: reason },
      )
    }
    if (!password.value) return
    // The account is saved by now: not knowing its tokens only leaves out the reminder.
    const remaining = await api<AccessToken[]>('/api/access-tokens').catch(() => [])
    if (remaining.some((token) => !isExpired(token))) outcome = 'review-tokens'
  })
  if (saved) emit('close', outcome)
}
</script>

<template>
  <TabbedModal
    v-model="tab"
    :title="t('account.title')"
    :tabs="tabs"
    :dismissible="!busy"
    :close="{ disabled: busy }"
  >
    <template #login>
      <form
        :id="formId"
        class="flex flex-col gap-4 [&_input]:text-(length:--text-base)"
        @submit.prevent="save"
      >
        <UFormField :label="t('app.username')" required>
          <UInput
            v-model="name"
            name="username"
            autocomplete="username"
            maxlength="200"
            class="w-full"
            :disabled="busy"
          />
        </UFormField>
        <UFormField :label="t('account.currentPassword')" required>
          <UInput
            v-model="currentPassword"
            name="currentPassword"
            type="password"
            autocomplete="current-password"
            maxlength="1024"
            class="w-full"
            :disabled="busy"
          />
        </UFormField>
        <UFormField :label="t('account.newPassword')" :hint="t('app.optional')">
          <UInput
            v-model="password"
            name="newPassword"
            type="password"
            autocomplete="new-password"
            minlength="8"
            maxlength="1024"
            class="w-full"
            :disabled="busy"
          />
        </UFormField>
        <UFormField
          v-if="password"
          :label="t('account.confirmPassword')"
          :error="mismatch ? t('account.passwordMismatch') : undefined"
          required
        >
          <UInput
            v-model="confirmation"
            name="confirmPassword"
            type="password"
            autocomplete="new-password"
            maxlength="1024"
            class="w-full"
            :disabled="busy"
          />
        </UFormField>
        <p v-if="password" class="text-xs leading-normal text-muted">
          {{ t('account.otherSessions') }}
        </p>
        <ErrorAlert :message="error" />
      </form>
    </template>
    <template #integrations><AccessTokens /></template>
    <template #footer>
      <UButton
        v-if="tab === 'integrations'"
        key="done"
        color="neutral"
        variant="outline"
        @click="emit('close')"
      >
        {{ t('common.done') }}
      </UButton>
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
        <UButton key="save" type="submit" :form="formId" :loading="busy" :disabled="!ready">
          {{ t('common.save') }}
        </UButton>
      </template>
    </template>
  </TabbedModal>
</template>
