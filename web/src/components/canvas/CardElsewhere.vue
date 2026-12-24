<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import UIcon from '@nuxt/ui/components/Icon.vue'
import { vCardControl } from '../../composables/canvas/card-control'

defineProps<{ local?: boolean; busy?: boolean; disabled?: boolean }>()
defineEmits<{ reclaim: [] }>()
const { t } = useI18n()
</script>
<template>
  <div v-card-control class="card-elsewhere" @click.stop>
    <div class="flex flex-col items-center gap-3 text-sm text-toned">
      <UIcon
        :name="local ? 'i-lucide-picture-in-picture-2' : 'i-lucide-external-link'"
        class="presentation-icon size-8 text-muted"
      />
      <span>{{ t(local ? 'app.inPip' : 'terminal.maximized') }}</span>
      <UButton
        color="neutral"
        variant="outline"
        size="xs"
        :loading="busy"
        :disabled="disabled"
        :label="t('automation.takeBack')"
        @click="$emit('reclaim')"
      />
    </div>
  </div>
</template>
<style scoped>
.card-elsewhere {
  container-type: size;
  display: grid;
  place-items: center;
  flex: 1;
  min-height: 0;
  z-index: 5;
}
@container (height < 8rem) {
  .card-elsewhere > div {
    flex-direction: row;
    gap: 0.5rem;
  }
  .presentation-icon {
    width: 1rem;
    height: 1rem;
  }
}
</style>
