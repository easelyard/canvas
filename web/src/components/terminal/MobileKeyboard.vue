<script setup lang="ts">
import { computed, onBeforeUnmount, ref, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { vCardControl } from '../../composables/canvas/card-control'
import { useKeyPresses } from '../../composables/terminal/key-presses'
import type { TerminalHandle } from '../../composables/terminal/terminal-mount'
import type { TerminalStatus } from '../../composables/terminal/terminal-session'
import { helperKeys } from '../../utils/terminal/key-deck'
import type { TerminalTouchMode } from '../../utils/terminal/terminal-touch'
import CanvasGlyph from '../CanvasGlyph.vue'
import MobileKeyActions from './MobileKeyActions.vue'
import MobileKeyDeck from './MobileKeyDeck.vue'
import TerminalTextSheet from './TerminalTextSheet.vue'

const { status, disabled, terminal } = defineProps<{
  /** Absent while it starts: the keyboard is there before, so the terminal opens at its size. */
  terminal?: TerminalHandle
  status: TerminalStatus
  disabled: boolean
}>()
const touchMode = defineModel<TerminalTouchMode>('touchMode', { required: true })
const emit = defineEmits<{ composer: [] }>()
const { t } = useI18n()
// The composer's editor must mount within the tap that opens it, so the IME moves in that gesture.
void import('./TerminalComposer.vue')

/** The composer owns input: helper keys and the keyboard switch stay in place, disabled. */
const composing = computed(() => status.keyboardComposer)
const inactive = computed(() => disabled || composing.value)
const keys = computed(helperKeys)
const presses = useKeyPresses({
  enabled: () => !inactive.value,
  modifiers: () => status.modifiers,
  setModifiers: (value) => terminal?.setModifiers(value),
  send: (key, modifiers) => terminal?.sendKey(key, modifiers),
})
const switchLabel = computed(() =>
  t(
    status.keyboardMode === 'system'
      ? 'terminal.keyboard.switchToBuiltin'
      : 'terminal.keyboard.switchToSystem',
  ),
)
function switchKeyboard() {
  presses.cancel()
  terminal?.switchKeyboard()
}

const selectingText = ref(false)
function selectText() {
  presses.cancel()
  selectingText.value = true
}

// The picker outlives the keys: the keyboard may close while the system shows it.
const fileInput = useTemplateRef<HTMLInputElement>('fileInput')
let picked: ReturnType<TerminalHandle['prepareFiles']>
function pickFiles() {
  picked?.dispose()
  picked = terminal?.prepareFiles()
  if (picked) fileInput.value?.click()
}
function filesPicked() {
  const input = fileInput.value!
  picked?.complete([...(input.files ?? [])])
  picked = undefined
  input.value = ''
}
onBeforeUnmount(() => picked?.dispose())

watch(
  () => disabled,
  (disabled) => {
    if (!disabled) return
    presses.reset()
    selectingText.value = false
    terminal?.setModifiers({})
  },
)
watch([() => status.keyboardRequested, () => status.keyboardMode], () => {
  presses.cancel()
  if (!status.keyboardRequested) selectingText.value = false
})
</script>

<template>
  <section
    v-card-control
    class="mobile-keyboard"
    @keydown.esc.stop.prevent="presses.send('Escape')"
  >
    <div
      class="mobile-key-row"
      role="toolbar"
      :aria-label="t('terminal.keyboard.helperKeys')"
      @contextmenu.prevent
      @pointerdown="composing && $event.preventDefault()"
      @mousedown="composing && $event.preventDefault()"
    >
      <button
        v-for="key in keys"
        :key="key.key"
        type="button"
        :disabled="inactive"
        :aria-label="key.label"
        :aria-pressed="presses.pressed(key.key)"
        :class="{ 'arrow-key': key.symbol }"
        v-on="presses.on(key.key)"
      >
        {{ presses.face(key) }}
      </button>
      <button
        type="button"
        :disabled="inactive"
        :aria-label="switchLabel"
        :title="switchLabel"
        :aria-pressed="status.keyboardMode === 'builtin'"
        :class="{
          active:
            (status.keyboardRequested && status.keyboardMode === 'builtin') ||
            status.modifiers.shift ||
            status.modifiers.alt ||
            status.modifiers.meta,
        }"
        @pointerdown.prevent
        @click="switchKeyboard"
      >
        <CanvasGlyph name="keyboard-switch" :size="19" />
      </button>
    </div>
    <div
      v-if="status.keyboardDeck"
      class="mobile-key-dock"
      role="region"
      :aria-label="t('terminal.keyboard.builtin')"
    >
      <MobileKeyActions
        v-model:touch-mode="touchMode"
        :terminal="terminal"
        :status="status"
        :disabled="disabled"
        @files="pickFiles"
        @composer="emit('composer')"
        @select-text="selectText"
      />
      <MobileKeyDeck :presses="presses" :disabled="disabled" />
    </div>
    <input
      ref="fileInput"
      class="hidden"
      type="file"
      multiple
      tabindex="-1"
      :aria-label="t('terminal.upload.file')"
      @change="filesPicked"
      @cancel="filesPicked"
    />
    <TerminalTextSheet
      v-if="selectingText && terminal"
      :terminal="terminal"
      @close="selectingText = false"
    />
  </section>
</template>

<style scoped>
.mobile-keyboard {
  --key-on: color-mix(in srgb, var(--ui-primary) 55%, var(--surface));
  --key-on-fg: color-mix(in srgb, var(--ui-primary) 30%, var(--ui-text-highlighted));
  --key-gap: 0.25rem;
  position: relative;
  flex: 0 0 auto;
  min-width: 0;
  border-top: 1px solid var(--ui-border-accented);
  background: var(--surface);
  /* One gutter around every row and one gap between rows. */
  display: flex;
  flex-direction: column;
  gap: var(--key-gap);
  padding: var(--key-gap) var(--key-gap) calc(var(--key-gap) + var(--mobile-safe-bottom, 0px));
  color: var(--ui-text);
  z-index: 6;
  touch-action: manipulation;
}
.mobile-key-row {
  position: relative;
  z-index: 3;
  display: grid;
  grid-template-columns: repeat(8, minmax(0, 1fr));
  gap: var(--key-gap);
}
.mobile-key-dock {
  display: flex;
  flex-direction: column;
  gap: var(--key-gap);
  min-height: 0;
}
/* The look of every key. `:where` lets the rows and the deck size and shade their own. */
.mobile-keyboard :deep(:where(button)) {
  min-height: 2.75rem;
  min-width: 2.75rem;
  padding: 0 0.5rem;
  border: 1px solid var(--ui-border-accented);
  border-bottom-color: var(--control-edge);
  border-radius: calc(var(--ui-radius) * 1.5);
  /* Letter keys above modifier keys above the panel, as on a system keyboard. */
  background: color-mix(in oklab, var(--ui-bg-elevated) 60%, var(--ui-bg-accented));
  box-shadow: var(--key-rest-shadow);
  color: var(--ui-text);
  font-size: var(--text-sm);
  line-height: 1;
  touch-action: manipulation;
  user-select: none;
  -webkit-user-select: none;
  -webkit-touch-callout: none;
  white-space: nowrap;
  -webkit-tap-highlight-color: transparent;
}
.mobile-keyboard :deep(:where(button):active) {
  background: var(--ui-bg-accented);
  border-color: var(--ui-color-neutral-500);
  box-shadow: var(--key-pressed-shadow);
}
.mobile-keyboard :deep(:where(button):is([aria-pressed='true'], .active)) {
  background: var(--key-on);
  border-color: var(--ui-primary);
  color: var(--key-on-fg);
  box-shadow: var(--key-shadow);
}
.mobile-keyboard :deep(:where(button):focus-visible) {
  outline: 2px solid var(--key-on-fg);
  outline-offset: -0.25rem;
}
.mobile-keyboard :deep(:where(button):disabled) {
  opacity: 0.4;
  cursor: default;
}
@media (hover: hover) {
  .mobile-keyboard
    :deep(:where(button):hover:not(:disabled):not([aria-pressed='true']):not(.active)) {
    background: var(--ui-bg-accented);
    border-color: var(--control-edge);
  }
}
.mobile-key-row > button {
  min-width: 0;
  min-height: 2.5rem;
  height: 2.75rem;
  padding: 0;
}
.mobile-key-row > .arrow-key {
  font-size: var(--text-xl);
  font-family: system-ui, sans-serif;
}
</style>
