<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import { isExpired, type AccessToken } from '../../../../shared/access-tokens'
import { api, segment, write } from '../../api/api'
import { useApiResource } from '../../composables/api-resource'
import { ask, confirmAction } from '../../composables/dialogs'
import { useTimeFormat } from '../../composables/time-format'
import FeatureFailure from '../feature/FeatureFailure.vue'
import AccessTokenDialog from './AccessTokenDialog.vue'

// The personal access tokens of this account, newest first, each until it is deleted here.
const { t } = useI18n()
const { date, when } = useTimeFormat()
const {
  result: tokens,
  failure,
  refresh,
} = useApiResource(
  () => 'access-tokens',
  (signal) => api<AccessToken[]>('/api/access-tokens', { signal }),
)
const expiry = (token: AccessToken) =>
  token.expiresAt === null
    ? t('account.token.noExpiry')
    : isExpired(token)
      ? t('account.token.expired')
      : t('account.token.expires', { date: date(token.expiresAt) })
const use = ({ usedAt }: AccessToken) =>
  usedAt === null ? t('account.token.unused') : t('account.token.used', { time: when(usedAt) })

const create = () => ask(AccessTokenDialog).then(refresh)
function remove({ id, name }: AccessToken) {
  void confirmAction({
    title: t('account.token.deleteTitle'),
    description: t('account.token.deleteBody', { name }),
    button: t('common.delete'),
    danger: true,
    submit: () => write(`/api/access-tokens/${segment(id)}`, 'DELETE'),
  }).then((removed) => removed && refresh())
}
</script>

<template>
  <div class="grid gap-3">
    <UButton
      icon="i-lucide-plus"
      color="neutral"
      variant="outline"
      block
      :label="t('account.token.create')"
      @click="create"
    />
    <FeatureFailure
      v-if="failure"
      class="[--feature-page-gutter:0]"
      compact
      :error="failure"
      @retry="refresh"
    />
    <ul v-if="tokens?.length" class="grid gap-3" :aria-label="t('account.token.list')">
      <li v-for="token in tokens" :key="token.id" class="flex min-w-0 items-center gap-2">
        <div class="min-w-0 flex-1">
          <p
            class="truncate text-sm font-medium"
            :class="isExpired(token) ? 'text-muted' : 'text-highlighted'"
            :title="token.name"
          >
            {{ token.name }}
          </p>
          <p class="text-xs text-muted tabular-nums">
            <span :class="{ 'text-error': isExpired(token) }">{{ expiry(token) }}</span>
            · {{ use(token) }}
          </p>
        </div>
        <UButton
          icon="i-lucide-trash-2"
          color="error"
          variant="ghost"
          size="sm"
          square
          class="shrink-0"
          :aria-label="t('account.token.deleteNamed', { name: token.name })"
          :title="t('common.delete')"
          @click="remove(token)"
        />
      </li>
    </ul>
  </div>
</template>
