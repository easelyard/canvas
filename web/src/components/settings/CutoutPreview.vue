<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { computed } from 'vue'
import UButton from '@nuxt/ui/components/Button.vue'
import CardHeader from '../canvas/CardHeader.vue'
import CardHeaderActions from '../canvas/CardHeaderActions.vue'
import { terminalHeaderOrder, terminalHeaderTrailing } from '../terminal/terminal-header'

// The header of a maximized terminal on this phone, with the camera's column as the display
// settings give it: the real header and the real actions, so what it shows is what a card shows.
const { t } = useI18n()
const props = defineProps<{ overview: boolean; captured?: boolean }>()
// A shown capture app has none of the terminal's own shortcuts.
const shortcuts = computed(() => (props.captured ? [] : ['keyboard', 'zoom', 'composer', 'assets']))
const icons: Record<string, string> = {
  keyboard: 'i-lucide-keyboard',
  zoom: 'i-lucide-zoom-in',
  composer: 'i-lucide-square-pen',
  assets: 'i-lucide-package',
}
</script>

<template>
  <div class="cutout-preview-frame" aria-hidden="true" inert>
    <CardHeader class="cutout-preview" split preview>
      <span class="cutout-preview-control"><i /></span>
      <span class="cutout-preview-title">{{ t('terminal.previewTitle') }}</span>
      <template #actions
        ><CardHeaderActions
          :items="[]"
          expanded
          mobile
          :removable="!overview"
          :shortcuts="shortcuts"
          :priority="terminalHeaderOrder"
          :trailing="terminalHeaderTrailing"
          :add-label="t('terminal.action.addToCanvas')"
        >
          <template v-for="key in shortcuts" :key="key" #[key]
            ><UButton aria-hidden="true" tabindex="-1" :icon="icons[key]" /></template
        ></CardHeaderActions>
      </template>
    </CardHeader>
  </div>
</template>

<style scoped>
.cutout-preview-frame {
  position: absolute;
  top: 0;
  left: var(--ui-safe-left);
  right: var(--ui-safe-right);
  container-type: inline-size;
  pointer-events: none;
  user-select: none;
}
.cutout-preview {
  position: relative;
  background: var(--ui-bg-elevated);
  border-bottom: 1px solid var(--ui-border-accented);
  color: var(--ui-text);
  font-size: var(--text-base);
  font-weight: 500;
}
.cutout-preview-control {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  min-width: 44px;
  color: var(--ui-text-muted);
}
.cutout-preview-control > i {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--ui-success);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--ui-success) 8%, transparent);
}
.cutout-preview-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
/* The camera's column, hatched where the header leaves it. */
.cutout-preview[data-cutout-position]::before {
  content: '';
  position: absolute;
  inset-block: 0;
  width: var(--cutout-left, var(--cutout-center, var(--cutout-right, 0px)));
  background: repeating-linear-gradient(
    135deg,
    color-mix(in srgb, var(--ui-primary) 14%, transparent) 0 4px,
    color-mix(in srgb, var(--ui-primary) 3%, transparent) 4px 8px
  );
  border-inline: 1px solid color-mix(in srgb, var(--ui-primary) 40%, transparent);
}
.cutout-preview[data-cutout-position='left']::before {
  left: 0;
}
.cutout-preview[data-cutout-position='center']::before {
  left: 50%;
  translate: -50% 0;
}
.cutout-preview[data-cutout-position='right']::before {
  right: 0;
}
</style>
