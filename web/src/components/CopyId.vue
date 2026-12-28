<script setup lang="ts">
import UButton from '@nuxt/ui/components/Button.vue'
import { computed } from 'vue'
import { useTimeout } from '@vueuse/core'
import { useI18n } from 'vue-i18n'
import { copyText } from '../composables/clipboard'

// A record's id, shown as it is and copied by a click: quiet until hovered, and a check says the
// copy landed before it fades back. The click never reaches a row that leads somewhere else.
const { id, label: providedLabel } = defineProps<{ id: string; label?: string }>()
const { t } = useI18n()
const { isPending: copied, start } = useTimeout(1200, { controls: true, immediate: false })
async function copy() {
  if (await copyText(id, {}, { quiet: true })) start()
}
const label = computed(() => providedLabel ?? t('common.copyId'))
</script>

<template>
  <UButton
    class="copy-id"
    color="neutral"
    variant="ghost"
    size="xs"
    :icon="copied ? 'i-lucide-check' : 'i-lucide-copy'"
    :aria-label="label"
    :title="copied ? t('common.copied') : label"
    @click.stop="copy"
  >
    <code>{{ id }}</code>
  </UButton>
</template>

<style scoped>
.copy-id {
  min-width: 0;
  padding-inline: 0.25rem;
  color: var(--ui-text-dimmed);
  font-weight: 400;
}
.copy-id:hover {
  color: var(--ui-text-muted);
}
.copy-id code {
  overflow: hidden;
  font-family: var(--content-font-family);
  font-feature-settings: var(--content-font-features);
  font-size: var(--text-xs);
  text-overflow: ellipsis;
}
</style>
