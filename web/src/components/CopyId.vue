<script setup lang="ts">
import UButton from '@nuxt/ui/components/Button.vue'
import { computed, onBeforeUnmount, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { copyText } from '../utils/clipboard'

// A record's id, shown as it is and copied by a click: quiet until hovered, and a check says the
// copy landed before it fades back. The click never reaches a row that leads somewhere else.
const props = defineProps<{ id: string; label?: string }>()
const { t } = useI18n()
const copied = ref(false)
let timer: ReturnType<typeof setTimeout> | undefined
async function copy() {
  if (!(await copyText(props.id, {}, { quiet: true }))) return
  copied.value = true
  clearTimeout(timer)
  timer = setTimeout(() => (copied.value = false), 1200)
}
onBeforeUnmount(() => clearTimeout(timer))
const label = computed(() => props.label ?? t('common.copyId'))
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
  padding-inline: 4px;
  color: var(--ui-text-dimmed);
  font-weight: 400;
}
.copy-id:hover {
  color: var(--ui-text-muted);
}
.copy-id code {
  overflow: hidden;
  font-family: var(--content-font-family);
  font-size: var(--text-xs);
  text-overflow: ellipsis;
}
</style>
