<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import USeparator from '@nuxt/ui/components/Separator.vue'
import { useMobileLayout } from '../../composables/mobile-layout'

defineProps<{
  empty: boolean
  copy: () => void
  send?: () => void
  canSend: () => boolean
}>()
const { t } = useI18n()
const mobile = useMobileLayout()
</script>

<template>
  <div class="note-section flex items-center gap-0.5" @pointerdown.prevent @click.stop>
    <USeparator class="me-1 min-w-0 flex-1" :ui="{ border: 'border-accented' }" />
    <UButton
      color="neutral"
      variant="ghost"
      :size="mobile ? 'lg' : 'xs'"
      square
      icon="i-lucide-copy"
      :title="t('panels.note.copySection')"
      :aria-label="t('panels.note.copySection')"
      :disabled="empty"
      @click="copy"
    />
    <UButton
      v-if="send"
      color="neutral"
      variant="ghost"
      :size="mobile ? 'lg' : 'xs'"
      square
      class="terminal-composer-send"
      icon="i-lucide-send"
      :title="t('terminal.composer.send')"
      :aria-label="t('terminal.composer.send')"
      :disabled="empty || !canSend()"
      @click="send"
    />
  </div>
</template>
