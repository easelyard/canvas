<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import UIcon from '@nuxt/ui/components/Icon.vue'
import CanvasGlyph from '../CanvasGlyph.vue'
import ToolTransition from '../ToolTransition.vue'
import { usePointerButtons } from '../../composables/terminal/pointer-buttons'
import type { TerminalHandle } from '../../composables/terminal/terminal-mount'
import type { TerminalStatus } from '../../composables/terminal/terminal-session'
import type { TerminalTouchMode } from '../../utils/terminal/terminal-touch'

// The tools above the built-in keys: files, the composer, text selection, and what a touch does.
const props = defineProps<{
  terminal?: TerminalHandle
  status: TerminalStatus
  disabled: boolean
}>()
const emit = defineEmits<{ files: []; composer: []; selectText: [] }>()
const { t } = useI18n()
const buttons = usePointerButtons(
  (action) => props.terminal?.touchpadControl(action),
  () => props.disabled,
)
function chooseTouch(mode: TerminalTouchMode) {
  buttons.cancel()
  props.terminal?.setTouchMode(mode)
}
</script>

<template>
  <div
    class="mobile-key-actions"
    role="toolbar"
    :aria-label="t('terminal.keyboard.actions')"
    @contextmenu.prevent
  >
    <ToolTransition>
      <button
        key="file"
        type="button"
        :disabled="disabled"
        :aria-label="t('terminal.upload.file')"
        :title="t('terminal.upload.file')"
        @pointerdown.prevent
        @click="emit('files')"
      >
        <UIcon name="i-lucide-file" class="size-5" />
      </button>
      <button
        key="composer"
        type="button"
        :disabled="disabled"
        :aria-pressed="status.keyboardComposer"
        :aria-label="t('terminal.composer.title')"
        :title="t('terminal.composer.title')"
        @pointerdown.prevent
        @click="emit('composer')"
      >
        <UIcon name="i-lucide-square-pen" class="size-5" />
      </button>
      <button
        key="copy"
        type="button"
        :aria-label="t('terminal.keyboard.selectText')"
        :title="t('terminal.keyboard.selectText')"
        @pointerdown.prevent
        @click="emit('selectText')"
      >
        <UIcon name="i-lucide-copy" class="size-5" />
      </button>
      <button
        v-if="status.touchMode === 'touchpad'"
        key="left"
        type="button"
        class="mobile-mouse-button"
        :disabled="disabled"
        :aria-label="t('terminal.keyboard.mouseLeft')"
        :title="t('terminal.keyboard.mouseLeft')"
        :aria-pressed="buttons.held.value === 'left'"
        v-on="buttons.on('left')"
      >
        <UIcon name="i-lucide-mouse-left" class="size-5" />
      </button>
      <button
        v-if="status.touchMode === 'touchpad'"
        key="middle"
        type="button"
        class="mobile-mouse-button"
        :disabled="disabled"
        :aria-label="t('terminal.keyboard.mouseMiddle')"
        :title="t('terminal.keyboard.mouseMiddle')"
        :aria-pressed="buttons.held.value === 'middle'"
        v-on="buttons.on('middle')"
      >
        <CanvasGlyph name="mouse-middle" :size="18" />
      </button>
      <button
        v-if="status.touchMode === 'touchpad'"
        key="right"
        type="button"
        :disabled="disabled"
        :aria-label="t('terminal.keyboard.mouseRight')"
        :title="t('terminal.keyboard.mouseRight')"
        @pointerdown.prevent
        @click="terminal?.touchpadControl({ type: 'click', button: 'right' })"
      >
        <UIcon name="i-lucide-mouse-right" class="size-5" />
      </button>
      <button
        key="scroll"
        type="button"
        :aria-pressed="status.touchMode === 'scroll'"
        :aria-label="t('terminal.keyboard.touchScroll')"
        :title="t('terminal.keyboard.touchScroll')"
        @pointerdown.prevent
        @click="chooseTouch('scroll')"
      >
        <UIcon name="i-lucide-move-vertical" class="size-5" />
      </button>
      <button
        key="mouse"
        type="button"
        :disabled="disabled"
        :aria-pressed="status.touchMode === 'mouse'"
        :aria-label="t('terminal.keyboard.touchMouse')"
        :title="t('terminal.keyboard.touchMouse')"
        @pointerdown.prevent
        @click="chooseTouch('mouse')"
      >
        <UIcon name="i-lucide-mouse-pointer-2" class="size-5" />
      </button>
      <button
        key="touchpad"
        type="button"
        :disabled="disabled"
        :aria-pressed="status.touchMode === 'touchpad'"
        :aria-label="t('terminal.keyboard.touchpad')"
        :title="t('terminal.keyboard.touchpad')"
        @pointerdown.prevent
        @click="chooseTouch('touchpad')"
      >
        <UIcon name="i-lucide-touchpad" class="size-5" />
      </button>
    </ToolTransition>
  </div>
</template>

<style scoped>
.mobile-key-actions {
  position: relative;
  flex: 0 0 auto;
  display: flex;
  gap: var(--key-gap);
}
.mobile-key-actions button {
  display: flex;
  align-items: center;
  justify-content: center;
  flex: 1 1 0;
  min-width: 0;
  padding: 0;
}
.mobile-key-actions button:not([aria-pressed='true']) {
  background: var(--ui-bg-elevated);
  border-color: var(--ui-border-accented);
  color: var(--ui-text-toned);
}
.mobile-key-actions button:active {
  background: var(--ui-bg-accented);
}
.mobile-key-actions .mobile-mouse-button {
  touch-action: none;
}
</style>
