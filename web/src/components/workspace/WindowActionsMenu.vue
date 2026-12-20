<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import UDropdownMenu, { type DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue'
import { useCanvasScene } from '../../composables/canvas/scene/scene'
import { menuUiFor } from '../../composables/canvas/card-surface'
import { useWindowActions } from '../../composables/workspace/window-actions'
import { hasLiveTerminal } from '../../composables/terminal/terminals'
import { useTerminalSettings } from '../../composables/terminal/terminal-settings'
import { terminalIdentityKey } from '../../utils/terminal/terminal-identity'
import { activeInstance } from '../../composables/instances/instances'
import type { WindowRef } from '../../utils/workspace/canvas-membership'
import TerminalSettingsDialog from '../terminal/TerminalSettingsDialog.vue'

// A window's row in Connections: the same actions its card's … menu offers, from one definition
// (useWindowActions), so a window reads and behaves the same wherever it is listed.
const props = defineProps<{ window: WindowRef }>()
const { t } = useI18n()
const scene = useCanvasScene()
const { workspace } = scene
const open = ref(false)
const terminal = computed(() => workspace.terminalFor(props.window.terminalId))
const { overrides } = useTerminalSettings(() =>
  terminalIdentityKey(activeInstance.value.id, props.window.terminalId),
)
const settingsOpen = ref(false)
const actions = useWindowActions(
  scene,
  () => props.window,
  () => ({
    available: terminal.value?.listing.status === 'online' && !terminal.value.listing.error,
    closed: !terminal.value,
    scannable: open.value && hasLiveTerminal(props.window.terminalId),
  }),
  () => {
    settingsOpen.value = true
  },
)
const items = computed<DropdownMenuItem[][]>(() => [actions.items.value, [actions.close.value]])
const ui = computed(() => menuUiFor({ content: 'min-w-[180px]' }, items.value))
</script>

<template>
  <UDropdownMenu
    v-model:open="open"
    :items="items"
    :ui="ui"
    :content="{ side: 'bottom', align: 'end' }"
    :modal="false"
  >
    <UButton
      class="window-actions"
      icon="i-lucide-ellipsis"
      color="neutral"
      variant="ghost"
      size="xs"
      :active="open"
      :title="t('app.windowActions')"
      :aria-label="t('app.windowActions')"
    />
  </UDropdownMenu>
  <TerminalSettingsDialog v-model="overrides" :open="settingsOpen" @close="settingsOpen = false" />
</template>
