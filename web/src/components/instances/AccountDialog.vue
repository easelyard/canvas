<script setup lang="ts">
import { computed, nextTick, ref, useId, useTemplateRef } from 'vue'
import { useI18n } from 'vue-i18n'
import UModal from '../CanvasModal.vue'
import UButton from '@nuxt/ui/components/Button.vue'
import UInput from '@nuxt/ui/components/Input.vue'
import UFormField from '@nuxt/ui/components/FormField.vue'
import { ApiError, write } from '../../api/api'
import { activeInstance } from '../../composables/instances/instances'
import { useSubmit } from '../../composables/submit'
import { useSessionStore } from '../../stores/session'
import { formatInstanceLink } from '../../utils/instances/instance-url'
import InstanceQrShare from './InstanceQrShare.vue'

const emit = defineEmits<{ close: [] }>()
const session = useSessionStore()
const { busy, error, run } = useSubmit()
const { t } = useI18n()
const formId = useId()
const sharing = ref(false)
const shareButton = useTemplateRef('shareButton'),
  backButton = useTemplateRef('backButton')
const shareLink = computed(() =>
  formatInstanceLink(new URL(import.meta.env.BASE_URL, location.href).href, {
    base: activeInstance.value.base,
    name: activeInstance.value.name,
    username: session.username,
  }),
)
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
async function showShare(value: boolean) {
  sharing.value = value
  await nextTick()
  ;(value ? backButton.value : shareButton.value)?.$el?.focus({ preventScroll: true })
}
async function save() {
  if (!ready.value) return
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
  })
  if (saved) emit('close')
}
</script>

<template>
  <UModal
    :title="t(sharing ? 'account.shareQr' : 'account.title')"
    :dismissible="!busy"
    :close="{ disabled: busy }"
    :ui="{ content: 'account-dialog' }"
  >
    <template #body>
      <InstanceQrShare
        v-if="sharing"
        :link="shareLink"
        :name="activeInstance.name"
        :base="activeInstance.base"
        :username="session.username"
      />
      <form v-else :id="formId" class="account-form" @submit.prevent="save">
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
        <p v-if="password" class="account-session-hint">{{ t('account.otherSessions') }}</p>
        <p v-if="error" class="account-error" role="alert">{{ error }}</p>
      </form>
    </template>
    <template #footer>
      <div class="account-actions">
        <UButton
          v-if="sharing"
          ref="backButton"
          type="button"
          icon="i-lucide-arrow-left"
          color="neutral"
          variant="ghost"
          class="account-share-button"
          :aria-label="t('common.back')"
          :title="t('common.back')"
          @click="showShare(false)"
        />
        <template v-else>
          <UButton
            ref="shareButton"
            type="button"
            icon="i-lucide-qr-code"
            color="neutral"
            variant="ghost"
            class="account-share-button"
            :aria-label="t('account.shareQr')"
            :title="t('account.shareQr')"
            :disabled="busy"
            @click="showShare(true)"
          />
          <UButton color="neutral" variant="outline" :disabled="busy" @click="emit('close')">
            {{ t('common.cancel') }}
          </UButton>
          <UButton type="submit" :form="formId" :loading="busy" :disabled="!ready">
            {{ t('common.save') }}
          </UButton>
        </template>
      </div>
    </template>
  </UModal>
</template>

<style>
.account-dialog {
  width: min(26.25rem, calc(var(--mobile-width, var(--ui-viewport-width)) - 1.75rem));
  max-height: calc(var(--dialog-height) - 2rem);
}
.account-form {
  display: flex;
  flex-direction: column;
  gap: 1rem;
}
.account-form input {
  font-size: var(--text-base);
}
.account-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 0.5rem;
  width: 100%;
}
.account-share-button {
  margin-right: auto;
  align-self: stretch;
  min-width: 2rem;
  justify-content: center;
}
.account-session-hint {
  font-size: var(--text-xs);
  color: var(--ui-text-muted);
  line-height: 1.5;
}
.account-error {
  font-size: var(--text-sm);
  color: var(--ui-error);
}
</style>
