<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import { useCanvasScene } from '../../composables/canvas/scene/scene'
import { vCardControl } from '../../composables/canvas/card-control'
import type { CardKind } from '../../composables/canvas/card-focus'
import type { TerminalData, NoteData, AssetData } from '../../api/types'
defineProps<{ kind: CardKind; id: string; data: TerminalData | NoteData | AssetData }>()
const { t } = useI18n()
const { pip, cards } = useCanvasScene()
</script>
<template>
  <article
    class="canvas-card"
    :data-terminal-id="kind === 'terminal' ? id : undefined"
    data-presentation="paused"
  >
    <header class="card-header drag-handle flex items-center gap-2 bg-elevated px-2 py-1">
      <span class="min-w-0 flex-1 truncate text-sm">
        {{
          'asset' in data
            ? data.asset.name
            : 'title' in data
              ? data.title || t('app.note')
              : data.name
        }}
      </span>
      <UButton
        v-card-control
        color="neutral"
        variant="ghost"
        icon="i-lucide-maximize"
        :title="t('common.maximize')"
        :aria-label="t('common.maximize')"
        @click="cards.maximize(id)"
      />
    </header>
    <div class="flex flex-1 flex-col items-center justify-center gap-3 text-sm text-dimmed">
      {{ t('app.inPip') }}
      <UButton
        v-card-control
        color="neutral"
        variant="outline"
        size="xs"
        :label="t('automation.takeBack')"
        @click="pip.close()"
      />
    </div>
  </article>
</template>
