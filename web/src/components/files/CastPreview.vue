<script setup lang="ts">
import UButton from '@nuxt/ui/components/Button.vue'
import { useCardSurface } from '../../composables/canvas/card-surface'
import UDropdownMenu from '@nuxt/ui/components/DropdownMenu.vue'
import { computed, nextTick, onBeforeUnmount, ref, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { create, type Player } from 'asciinema-player'
import 'asciinema-player/dist/bundle/asciinema-player.css'
import { apiFetch } from '../../api/api'
import { cssColour, terminalThemes } from '../../../../shared/terminal-theme'
import { usePreviewControls } from '../../composables/files/preview-controls'
import { useMobileLayout } from '../../composables/mobile-layout'
import { formatBytes } from '../../utils/files/bytes'
import {
  castControlBar,
  castHeader,
  castLineHeight,
  castPreloadBytes,
} from '../../utils/files/cast'
import { terminalTextSize } from '../../composables/terminal/terminal-presentation'
import PreviewStatus from './PreviewStatus.vue'

// A terminal recording (asciicast) played where it is shown: in a card, or in the preview. It
// reads through the signed-in API like any file, and uses the recorded palette and Canvas's
// content font, with the app's own type around it. This module, and the player with it, loads only
// when a recording is first shown. Read, it says its own size (`loaded`): its terminal at the size
// terminal text has, with the controls under it, which a preview takes as an image's.
const { readOnly, path, size } = defineProps<{
  path: string
  title: string
  size: number
  readOnly?: boolean
}>()
const emit = defineEmits<{
  download: []
  loaded: [width: number, height: number]
  failed: []
}>()
const { t, n } = useI18n()
const touch = useMobileLayout()
const preview = useTemplateRef<HTMLElement>('preview')
const host = useTemplateRef<HTMLElement>('host')
/** Waiting to be played (`idle`), being read, playable, or not a recording this player can play. */
const status = ref<'idle' | 'loading' | 'ready' | 'failed'>('idle')
/** Recordings without a palette use Canvas's default. */
const terminalTheme = terminalThemes.dark
const theme = {
  '--cast-foreground': cssColour(terminalTheme.foreground),
  '--cast-background': cssColour(terminalTheme.background),
  ...Object.fromEntries(
    terminalTheme.ansi.map((colour, index) => [`--cast-${index}`, cssColour(colour)]),
  ),
}
let player: Player | undefined, request: AbortController | undefined
/** The recording's text, kept: a speed change plays the same bytes at another rate. */
let listed = ''
/** How fast it plays: the player takes it when it is made, so a change makes it again here. */
const speed = ref(1)
const speeds = [0.5, 1, 2, 4]
const speedItems = computed(() => [
  speeds.map((value) => ({
    label: `${value}×`,
    type: 'checkbox' as const,
    checked: speed.value === value,
    onSelect: () => void setSpeed(value),
  })),
])
const { open: speedOpen, surface: speedSurface } = useCardSurface({
  trigger: useTemplateRef('speedTrigger'),
  items: () => speedItems.value,
})
const { visible: controlsVisible } = usePreviewControls(preview, {
  alwaysShown: touch,
  pinned: speedOpen,
  ready: () => status.value === 'ready',
})

/**
 * The player's frame for `cols`×`rows` at terminal text size: its terminal measured as the player
 * measures one, in the content font and its line height, and its controls under it.
 */
function frameSize(root: HTMLElement, cols: number, rows: number) {
  // Measure in the card's own document and under the same content font: a detached card lives in
  // another document, and `--content-font-family` is set on the card's host, not on `body`.
  const doc = root.ownerDocument
  const probe = doc.createElement('div')
  probe.className = 'ap-default-term-ff'
  Object.assign(probe.style, {
    position: 'absolute',
    visibility: 'hidden',
    fontSize: `${terminalTextSize}px`,
  })
  probe.style.setProperty('--term-font-family', 'var(--content-font-family)')
  probe.style.setProperty('--term-line-height', `${castLineHeight}em`)
  const term = doc.createElement('div')
  term.className = 'ap-term'
  Object.assign(term.style, {
    width: `${cols}ch`,
    height: `${rows * castLineHeight}em`,
    fontSize: '100%',
  })
  probe.append(term)
  root.append(probe)
  const width = term.offsetWidth,
    height = term.offsetHeight
  probe.remove()
  return { width, height: height + (readOnly ? 0 : castControlBar) }
}
async function load(play: boolean) {
  player?.dispose()
  player = undefined
  request?.abort()
  const current = (request = new AbortController())
  status.value = 'loading'
  try {
    const response = await apiFetch(path, { signal: current.signal })
    if (!response.ok) throw new Error(String(response.status))
    const text = await response.text()
    if (current !== request || !host.value) return
    const header = castHeader(text)
    if (!header) throw new Error('Not a recording')
    listed = text
    if (header.cols && header.rows) {
      const { width, height } = frameSize(host.value, header.cols, header.rows)
      emit('loaded', width, height)
      // The preview takes that size before the player is drawn in it; made while it is still the
      // placeholder's size, the player would fit itself small and then grow into place.
      await nextTick()
      if (current !== request || !host.value) return
    }
    mount(play)
    status.value = 'ready'
  } catch {
    if (current === request && !current.signal.aborted) {
      status.value = 'failed'
      emit('failed')
    }
  }
}
/** The player in place, at the current speed, from `at` when it plays on into the same run. */
function mount(play: boolean, at?: number) {
  if (!host.value) return
  // Paused on its first second with its controls in view, it is a still of the terminal that
  // plays where it is pressed; a card that is only a preview shows the still alone.
  player = create({ data: listed }, host.value, {
    theme: 'auto/canvas',
    fit: 'both',
    terminalFontFamily: 'var(--content-font-family)',
    controls: !readOnly,
    speed: speed.value,
    ...(at ? { startAt: at } : {}),
    ...(play ? { autoPlay: true } : { preload: true, poster: 'npt:0:01' }),
  })
}
/**
 * Another speed is another player: the one Canvas has takes its rate when it is made. It goes on
 * from where it was, playing, as changing the rate of a recording should.
 */
async function setSpeed(value: number) {
  if (speed.value === value) return
  speed.value = value
  if (!player) return
  const at = player.getCurrentTime()
  player.dispose()
  player = undefined
  mount(true, Math.max(at, 0.01))
}
function show() {
  player?.dispose()
  player = undefined
  request?.abort()
  listed = ''
  status.value = 'idle'
  if (size <= castPreloadBytes) void load(false)
}
watch([host, () => path], ([element]) => element && show(), { flush: 'post' })
onBeforeUnmount(() => {
  request?.abort()
  player?.dispose()
})
</script>

<template>
  <div
    ref="preview"
    class="cast-preview"
    :class="{ 'controls-hidden': !controlsVisible }"
    :style="theme"
    role="group"
    :aria-label="title"
  >
    <div ref="host" class="cast-player" />
    <!-- How fast it plays, where the recording is: the player has no control of its own for it. -->
    <UDropdownMenu v-if="!readOnly && status === 'ready'" v-bind="speedSurface" :items="speedItems">
      <UButton
        ref="speedTrigger"
        class="cast-speed"
        :active="speedOpen"
        color="neutral"
        variant="outline"
        size="xs"
        :label="`${speed}×`"
        :aria-label="t('panels.file.speed', { speed })"
        :title="t('panels.file.speed', { speed })"
      />
    </UDropdownMenu>
    <PreviewStatus
      v-if="status === 'failed'"
      overlay
      :retry="show"
      :download="t('panels.file.download')"
      @download="emit('download')"
    />
    <PreviewStatus v-else-if="status === 'loading'" overlay loading />
    <div v-else-if="status === 'idle' && !readOnly" class="cast-status">
      <UButton
        color="neutral"
        variant="outline"
        icon="i-lucide-play"
        :label="t('panels.file.play', { size: formatBytes(size, n) })"
        @click="load(true)"
      />
    </div>
  </div>
</template>

<style scoped>
/* The rate control sits over the recording's top right corner, the picture under it as ever. */
.cast-speed {
  position: absolute;
  z-index: 31;
  top: 0.5rem;
  inset-inline-end: 0.5rem;
  background: color-mix(in oklab, var(--ui-bg) 90%, transparent);
  backdrop-filter: blur(8px);
  font-variant-numeric: tabular-nums;
  transition: opacity var(--duration) ease;
}
.cast-preview.controls-hidden .cast-speed {
  opacity: 0;
  pointer-events: none;
}
/* The player sits in the terminal's own surface, edge to edge, as a terminal card's grid does. */
.cast-preview {
  position: relative;
  display: flex;
  flex: 1;
  width: 100%;
  min-width: 0;
  min-height: 0;
  background: var(--ui-bg);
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
  gap: 0.5rem;
  padding: 0.75rem;
  color: var(--ui-text-muted);
  font-size: var(--text-xs);
}
/* The player's `canvas` theme: Canvas's terminal colours, read by the player from these. */
.cast-player :deep(div.ap-term) {
  font-feature-settings: var(--content-font-features);
}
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
  /* Keep the fitted terminal centered while the control bar overlays its bottom edge. */
  min-width: 100%;
  min-height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
}
.cast-player :deep(.ap-control-bar) {
  position: absolute;
  bottom: 0;
  left: 0;
  right: 0;
  background: color-mix(in oklab, var(--cast-background) 88%, transparent);
  backdrop-filter: blur(8px);
  font-family: var(--font-sans);
  font-size: var(--text-xs);
  transition: opacity var(--duration) ease;
}
.cast-preview.controls-hidden .cast-player :deep(.ap-control-bar) {
  opacity: 0;
  pointer-events: none;
}
@media (prefers-reduced-motion: reduce) {
  .cast-speed,
  .cast-player :deep(.ap-control-bar) {
    transition: none;
  }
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
