<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import UPopover from '@nuxt/ui/components/Popover.vue'
import UTabs from '@nuxt/ui/components/Tabs.vue'
import { activeInstance, sameOriginBase } from '../composables/instances/instances'
import { copyText } from '../utils/clipboard'

const props = defineProps<{ pairingUrl?: string }>()
const { t } = useI18n()
const open = ref(false)
const platforms = [
  { value: 'unix', label: 'macOS / Linux' },
  { value: 'windows', label: 'Windows' },
]
const platform = ref(navigator.platform.startsWith('Win') ? 'windows' : 'unix')
// The installer and the selected instance can be on different hosts.
const available = computed(() => {
  const url = new URL(props.pairingUrl || activeInstance.value.base)
  return (
    window.isSecureContext &&
    (url.protocol === 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
  )
})
const command = computed(() => {
  const windows = platform.value === 'windows'
  const quote = (s: string) => "'" + s.replaceAll("'", windows ? "''" : "'\\''") + "'"
  const script = quote(new URL('install.js', sameOriginBase).href)
  const download = windows ? `(Invoke-RestMethod ${script})` : `curl -fsS ${script}`
  if (!props.pairingUrl) return `${download} | node - ${quote(activeInstance.value.base)}`
  const url = quote(props.pairingUrl)
  return windows
    ? `$env:CANVAS_PAIR_URL=${url}; try { ${download} | node - } finally { Remove-Item Env:CANVAS_PAIR_URL }`
    : `${download} | CANVAS_PAIR_URL=${url} node -`
})
</script>

<template>
  <UPopover v-if="available" v-model:open="open" :content="{ side: 'top', align: 'start' }">
    <UButton
      icon="i-lucide-terminal"
      :active="open"
      color="neutral"
      variant="ghost"
      class="me-auto"
      :label="t('app.installCommand')"
    />
    <template #content>
      <div
        class="flex w-[min(27rem,calc(var(--ui-viewport-width)-3rem))] max-h-(--reka-popover-content-available-height) overflow-auto flex-col gap-3 p-3"
      >
        <UTabs v-model="platform" :items="platforms" :content="false" size="sm" color="neutral" />
        <code class="select-text rounded-md bg-muted p-2 text-xs break-all">{{ command }}</code>
        <div class="flex items-center justify-between gap-2">
          <span class="text-xs text-muted">
            {{ platform === 'windows' ? 'PowerShell' : 'sh' }} · Node.js 24+
          </span>
          <UButton
            icon="i-lucide-copy"
            size="sm"
            color="neutral"
            variant="outline"
            :label="t('common.copy')"
            @click="copyText(command)"
          />
        </div>
      </div>
    </template>
  </UPopover>
</template>
