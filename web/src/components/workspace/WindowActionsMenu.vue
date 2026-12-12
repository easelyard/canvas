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
const resource = computed(() => workspace.resourceFor(props.window))
const runtime = computed(() =>
  workspace.runtimes.find((item) => item.id === props.window.runtimeId),
)
const connection = computed(() =>
  workspace.connections.find((item) => item.id === runtime.value?.connectionId),
)
/** The same per-window overrides the card edits: one window, one set of settings. */
const { overrides } = useTerminalSettings(() =>
  connection.value
    ? terminalIdentityKey(
        activeInstance.value.id,
        connection.value,
        props.window.runtimeId,
        props.window.windowId,
      )
    : '',
)
const settingsOpen = ref(false)
const actions = useWindowActions(
  scene,
  () => props.window,
  () => ({
    available: !!resource.value.window && !resource.value.connection?.error,
    closed: !resource.value.window,
    scannable: hasLiveTerminal(props.window.runtimeId, props.window.windowId),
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
