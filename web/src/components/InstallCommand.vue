<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import UPopover from '@nuxt/ui/components/Popover.vue'
import UIcon from '@nuxt/ui/components/Icon.vue'
import { activeInstance, sameOriginBase } from '../composables/instances/instances'
import { copyText } from '../composables/clipboard'

const props = defineProps<{ pairingUrl?: string }>()
const { t } = useI18n()
const open = ref(false)
// The installer and the selected instance can be on different hosts.
const available = computed(() => {
  const url = new URL(props.pairingUrl || activeInstance.value.base)
  return (
    window.isSecureContext &&
    (url.protocol === 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
  )
})
function command(windows: boolean) {
  const quote = (s: string) => "'" + s.replaceAll("'", windows ? "''" : "'\\''") + "'"
  const script = quote(new URL('install.js', sameOriginBase).href)
  const download = windows ? `(Invoke-RestMethod ${script})` : `curl -fsS ${script}`
  if (!props.pairingUrl) return `${download} | node - ${quote(activeInstance.value.base)}`
  const url = quote(props.pairingUrl)
  return windows
    ? `$env:CANVAS_PAIR_URL=${url}; try { ${download} | node - } finally { Remove-Item Env:CANVAS_PAIR_URL }`
    : `${download} | CANVAS_PAIR_URL=${url} node -`
}
const rows = computed(() => [
  { windows: false, label: 'Linux / macOS', command: command(false) },
  { windows: true, label: 'Windows', command: command(true) },
])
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
        class="flex w-[min(28rem,calc(var(--ui-viewport-width)-3rem))] max-h-(--reka-popover-content-available-height) flex-col gap-4 overflow-auto p-4"
      >
        <div v-for="row in rows" :key="row.label" class="flex min-w-0 flex-col gap-1.5">
          <div class="flex items-center gap-1.5 text-sm/5">
            <span class="sr-only">{{ row.label }}</span>
            <template v-if="row.windows">
              <UIcon name="i-mdi-microsoft-windows" class="size-5" />
              PowerShell
            </template>
            <template v-else>
              <UIcon name="i-mdi-linux" class="size-5" />
              <UIcon name="i-mdi-apple" class="size-5" />
            </template>
          </div>
          <div class="flex items-center gap-2 rounded-md bg-muted py-1 ps-3 pe-1">
            <code class="min-w-0 flex-1 truncate select-all text-xs">{{ row.command }}</code>
            <UButton
              icon="i-lucide-copy"
              color="neutral"
              variant="ghost"
              class="shrink-0"
              :aria-label="t('app.copyInstallCommand', { platform: row.label })"
              :title="t('app.copyInstallCommand', { platform: row.label })"
              @click="copyText(row.command)"
            />
          </div>
        </div>
        <span class="text-xs text-muted">Node.js 26.15.1+</span>
      </div>
    </template>
  </UPopover>
</template>
