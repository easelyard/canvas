<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import UDropdownMenu, { type DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue'
import USlideover from '@nuxt/ui/components/Slideover.vue'
import { useCanvasScene } from '../../composables/canvas/scene/scene'
import { usePointerDismiss } from '../../composables/pointer-dismiss'
import FeatureFailure from '../feature/FeatureFailure.vue'
import FeatureSkeleton from '../feature/FeatureSkeleton.vue'
import type { Connection } from '../../api/types'
import {
  editConnection,
  removeConnection,
  resetPairing,
} from '../../composables/connections/dialogs'
import RuntimeCard from './RuntimeCard.vue'

// Every connection with its spaces and windows, and the native operations on them.
const { t } = useI18n()
const scene = useCanvasScene()
const { workspace, shell } = scene
const expanded = ref('')
const openMenu = ref('')
/** A click elsewhere closes the panel and keeps the focus that click gave. */
let clickedOutside = false
// Canvas and terminal gestures stop pointer events before the panel's own outside listener.
usePointerDismiss(
  computed({
    get: () => shell.connectionsOpen && !shell.modalOpen,
    set: (open) => {
      clickedOutside = !open
      shell.connectionsOpen = open
    },
  }),
  () => document.querySelector<HTMLElement>('.connections-panel'),
  {
    // A window's menu opens over the panel, outside its element: choosing from it is not leaving.
    outside: (event) =>
      !event.composedPath().some((item) => item instanceof Element && item.role === 'menu'),
  },
)
const content = {
  // Focus returning to a menu's trigger is not a reason to close.
  onFocusOutside: (event: Event) => event.preventDefault(),
  onPointerDownOutside() {
    clickedOutside = true
  },
}
// The panel returns focus to its opener itself: the dialog would also do so after a click
// on a terminal, whose pointer events it never sees.
let opener: HTMLElement | undefined
watch(
  () => shell.connectionsOpen,
  (open) => {
    if (open) {
      opener = document.activeElement instanceof HTMLElement ? document.activeElement : undefined
      opener?.blur()
      return
    }
    if (!clickedOutside && opener?.isConnected) opener.focus({ preventScroll: true })
    clickedOutside = false
    opener = undefined
  },
  { flush: 'sync' },
)
function connectionItems(connection: Connection): DropdownMenuItem[][] {
  return [
    [
      {
        label: t('app.addRuntimeMenu'),
        icon: 'i-lucide-plus',
        onSelect: () => editConnection(connection, { newRuntime: true }),
      },
      {
        label: t('app.editConnectionAction'),
        icon: 'i-lucide-pencil',
        onSelect: () => editConnection(connection),
      },
      ...(connection.transport === 'connect'
        ? [
            {
              label: t('app.resetPairingAction'),
              icon: 'i-lucide-key-round',
              onSelect: () => resetPairing(connection),
            },
          ]
        : []),
    ],
    [
      {
        label: t('app.removeConnectionAction'),
        icon: 'i-lucide-trash',
        color: 'error',
        onSelect: () => removeConnection(connection),
      },
    ],
  ]
}
</script>

<template>
  <USlideover
    v-model:open="shell.connectionsOpen"
    :title="t('app.connectionsWindows')"
    :modal="false"
    :overlay="false"
    :content="content"
    :ui="{
      content:
        'connections-panel top-[var(--window-controls-height)] w-[min(23.75rem,var(--ui-viewport-width))]',
      body: 'flex flex-col gap-3',
    }"
  >
    <template #body>
      <UButton icon="i-lucide-plus" block @click="editConnection()">
        {{ t('app.addConnection') }}
      </UButton>
      <FeatureSkeleton
        v-if="!workspace.state && !workspace.loadFailure"
        variant="row"
        :rows="3"
        raised
      />
      <FeatureFailure
        v-else-if="!workspace.state"
        :message="t('app.loadFailed')"
        @retry="workspace.refresh()"
      />
      <section
        v-for="{ connection, runtimes } in workspace.connectionGroups"
        :key="connection.id"
        class="connection-group flex min-w-0 shrink-0 flex-col gap-3"
        :aria-label="connection.name"
      >
        <header class="connection-row flex items-center gap-2">
          <h2
            class="min-w-0 flex-1 truncate text-sm font-medium text-muted"
            :title="connection.name"
          >
            {{ connection.name }}
          </h2>
          <UDropdownMenu
            :open="openMenu === connection.id"
            :items="connectionItems(connection)"
            :modal="false"
            :content="{ side: 'bottom', align: 'end' }"
            @update:open="openMenu = $event ? connection.id : ''"
          >
            <UButton
              :active="openMenu === connection.id"
              icon="i-lucide-ellipsis"
              color="neutral"
              variant="ghost"
              size="xs"
              :title="t('app.connectionActions')"
              :aria-label="t('app.connectionActions')"
            />
          </UDropdownMenu>
        </header>
        <UButton
          v-if="!runtimes.length"
          icon="i-lucide-plus"
          color="neutral"
          variant="ghost"
          block
          class="min-h-12 rounded-md border border-dashed border-accented text-muted"
          @click="editConnection(connection, { newRuntime: true })"
        >
          {{ t('app.addRuntime') }}
        </UButton>
        <RuntimeCard
          v-for="{ runtime, listing } in runtimes"
          :key="runtime.id"
          :connection="connection"
          :runtime="runtime"
          :listing="listing"
          :open="expanded === runtime.id"
          @update:open="expanded = $event ? runtime.id : ''"
        />
      </section>
    </template>
  </USlideover>
</template>
