<script setup lang="ts">
import UButton from '@nuxt/ui/components/Button.vue'
import UIcon from '@nuxt/ui/components/Icon.vue'
import { onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { create, type Player } from 'asciinema-player'
import 'asciinema-player/dist/bundle/asciinema-player.css'
import { apiFetch } from '../../api/api'
import { cssColour, terminalTheme } from '../../../../shared/terminal-theme'
import { formatBytes } from '../../utils/files/bytes'

// A terminal recording (asciicast) played where it is shown: in a card, or in the preview. It
// reads through the signed-in API like any file, and plays in Canvas's terminal colours and
// content font, with the app's own type around it. This module, and the player with it, loads only
// when a recording is first shown.
const props = defineProps<{ path: string; title: string; size: number; readOnly?: boolean }>()
const emit = defineEmits<{ download: [] }>()
const { t, n } = useI18n()
const host = ref<HTMLElement>()
/** Waiting to be played (`idle`), being read, playable, or not a recording this player can play. */
const status = ref<'idle' | 'loading' | 'ready' | 'failed'>('idle')
/**
 * A recording the player holds whole, as it must to seek. One up to this size opens on a still of
 * its first second as soon as it is shown; a larger one is read only when it is played.
 */
const PRELOAD_BYTES = 8 * 1024 * 1024
/** The terminal theme, as the variables the player's `canvas` theme reads (style below). */
const theme = {
  '--cast-foreground': cssColour(terminalTheme.foreground),
  '--cast-background': cssColour(terminalTheme.background),
  ...Object.fromEntries(
    terminalTheme.ansi.map((colour, index) => [`--cast-${index}`, cssColour(colour)]),
  ),
}
let player: Player | undefined, request: AbortController | undefined

/** A recording's first line names its format; anything else is not one the player can play. */
function playable(text: string) {
  try {
    const header = JSON.parse(text.slice(0, text.indexOf('\n')))
    return header?.version === 2 || header?.version === 3
  } catch {
    return false
  }
}
async function load(play: boolean) {
  player?.dispose()
  player = undefined
  request?.abort()
  const current = (request = new AbortController())
  status.value = 'loading'
  try {
    const response = await apiFetch(props.path, { signal: current.signal })
    if (!response.ok) throw new Error(String(response.status))
    const text = await response.text()
    if (current !== request || !host.value) return
    if (!playable(text)) throw new Error('Not a recording')
    // Paused on its first second with its controls in view, it is a still of the terminal that
    // plays where it is pressed; a card that is only a preview shows the still alone.
    player = create({ data: text }, host.value, {
      theme: 'canvas',
      fit: 'both',
      terminalFontFamily: 'var(--content-font-family)',
      controls: !props.readOnly,
      ...(play ? { autoPlay: true } : { preload: true, poster: 'npt:0:01' }),
    })
    status.value = 'ready'
  } catch {
    if (current === request && !current.signal.aborted) status.value = 'failed'
  }
}
function show() {
  player?.dispose()
  player = undefined
  request?.abort()
  status.value = 'idle'
  if (props.size <= PRELOAD_BYTES) void load(false)
}
watch([host, () => props.path], ([element]) => element && show(), { flush: 'post' })
onBeforeUnmount(() => {
  request?.abort()
  player?.dispose()
})
</script>

<template>
  <div class="cast-preview" :style="theme" role="group" :aria-label="title">
    <div ref="host" class="cast-player" />
    <div
      v-if="status !== 'ready'"
      class="cast-status"
      :role="status === 'failed' ? 'alert' : 'status'"
    >
      <template v-if="status === 'failed'"
        ><span>{{ t('panels.preview.unavailable') }}</span
        ><UButton variant="link" size="xs" @click="show">{{ t('common.retry') }}</UButton
        ><UButton variant="link" size="xs" @click="emit('download')">{{
          t('panels.file.download')
        }}</UButton></template
      >
      <UButton
        v-else-if="status === 'idle' && !readOnly"
        color="neutral"
        variant="outline"
        icon="i-lucide-play"
        :label="t('panels.file.play', { size: formatBytes(size, n) })"
        @click="load(true)"
      />
      <template v-else-if="status === 'loading'"
        ><UIcon
          name="i-lucide-loader-circle"
          class="spinner size-3.5 shrink-0 motion-safe:animate-spin"
        />{{ t('common.loading') }}</template
      >
    </div>
  </div>
</template>

<style scoped>
/* The player sits in the terminal's own surface, edge to edge, as a terminal card's grid does. */
.cast-preview {
  position: relative;
  display: flex;
  flex: 1;
  width: 100%;
  min-width: 0;
  min-height: 0;
  background: var(--terminal-bg);
}
.cast-player {
  flex: 1;
  min-width: 0;
  min-height: 0;
}
.cast-status {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 12px;
  color: var(--ui-text-muted);
  font-size: var(--text-xs);
}
/* The player's `canvas` theme: Canvas's terminal colours, read by the player from these. */
.cast-player :deep(.ap-player.asciinema-player-theme-canvas) {
  --term-color-foreground: var(--cast-foreground);
  --term-color-background: var(--cast-background);
  --term-color-0: var(--cast-0);
  --term-color-1: var(--cast-1);
  --term-color-2: var(--cast-2);
  --term-color-3: var(--cast-3);
  --term-color-4: var(--cast-4);
  --term-color-5: var(--cast-5);
  --term-color-6: var(--cast-6);
  --term-color-7: var(--cast-7);
  --term-color-8: var(--cast-8);
  --term-color-9: var(--cast-9);
  --term-color-10: var(--cast-10);
  --term-color-11: var(--cast-11);
  --term-color-12: var(--cast-12);
  --term-color-13: var(--cast-13);
  --term-color-14: var(--cast-14);
  --term-color-15: var(--cast-15);
  border-radius: 0;
}
/* It starts at the top, as a terminal does; what its shape leaves free is the terminal's ground. */
.cast-player :deep(.ap-wrapper) {
  align-items: flex-start;
}
/* Its controls are the app's: its type, sizes and timing, not the player's own. */
.cast-player :deep(.ap-control-bar) {
  font-family: var(--font-sans);
  font-size: var(--text-xs);
  transition-duration: var(--duration);
}
.cast-player :deep(.ap-control-bar .ap-timer),
.cast-player :deep(.ap-control-bar .ap-timer span) {
  font-family: inherit;
  font-size: var(--text-xs);
  font-weight: 500;
  font-variant-numeric: tabular-nums;
}
/* Pressing the still plays it; the player's own badge over it would be a stranger's mark. */
.cast-player :deep(.ap-overlay-start) {
  background: none;
}
.cast-player :deep(.ap-overlay-start .ap-play-button) {
  display: none;
}
</style>
