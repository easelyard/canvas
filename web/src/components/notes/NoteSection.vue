<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import { computed } from 'vue'
import { useMobileLayout } from '../../composables/mobile-layout'

const props = defineProps<{
  inline?: boolean
  empty: boolean
  copy: () => void
  send?: () => void
  canSend: () => boolean
}>()
const { t } = useI18n()
const mobile = useMobileLayout()
const label = computed(() => t(props.inline ? 'panels.note.copySection' : 'common.copy'))
</script>

<template>
  <div
    class="note-section flex shrink-0 items-center justify-end gap-0.5"
    :class="empty ? 'pointer-events-none *:invisible' : 'reveal'"
    @pointerdown.prevent
    @click.stop
  >
    <UButton
      color="neutral"
      variant="ghost"
      :size="mobile ? 'lg' : 'sm'"
      :class="mobile && 'min-h-[44px] min-w-[44px] justify-center'"
      square
      class="note-copy"
      icon="i-lucide-copy"
      :title="label"
      :aria-label="label"
      :disabled="empty"
      @click="copy"
    />
    <UButton
      v-if="send"
      color="neutral"
      variant="ghost"
      :size="mobile ? 'lg' : 'sm'"
      :class="mobile && 'min-h-[44px] min-w-[44px] justify-center'"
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

<style scoped>
@media (prefers-reduced-motion: no-preference) {
  .reveal > * {
    animation: reveal var(--duration) ease-out;
  }
  @keyframes reveal {
    from {
      opacity: 0;
      transform: translateY(3px);
    }
  }
}
</style>
