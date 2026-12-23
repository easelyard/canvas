<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import UCollapsible from '@nuxt/ui/components/Collapsible.vue'
import UDropdownMenu, { type DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue'
import { runtimeKind, transportLabel } from '../../utils/connections/connection-display'
import UIcon from '@nuxt/ui/components/Icon.vue'
import USlideover from '@nuxt/ui/components/Slideover.vue'
import { api, apiContext, write, segment } from '../../api/api'
import { useCanvasScene } from '../../composables/canvas/scene/scene'
import { usePointerDismiss } from '../../composables/pointer-dismiss'
import { statusLabel } from '../../utils/status'
import FeatureFailure from '../feature/FeatureFailure.vue'
import FeatureSkeleton from '../feature/FeatureSkeleton.vue'
import StatusDot from '../StatusDot.vue'
import type { ProgramStatus, Connection, Runtime } from '../../api/types'
import { needsAttention } from '../../utils/workspace/canvas-status'
import { isReachable } from '../../utils/workspace/runtime-status'
import { confirmAction } from '../../composables/dialogs'
import { notify } from '../../composables/notify'
import { editConnection, pairingLink, showPairing } from '../../composables/connections/dialogs'
import { useDnd } from '../../composables/workspace/dnd'
import { useTreeActions } from '../../composables/workspace/tree-actions'
import WindowActionsMenu from '../workspace/WindowActionsMenu.vue'
import WindowTitle from '../workspace/WindowTitle.vue'

// Every connection with its spaces and windows, and the native operations on them.
const { t } = useI18n()
const scene = useCanvasScene()
const { workspace, shell } = scene
const dnd = useDnd()
const tree = useTreeActions()
/** A quieted window reads as not reported here too; its own card keeps the real details. */
const shownStatus = (status: ProgramStatus, terminalId: string) =>
  dnd.windowMuted(terminalId) ? 'unknown' : status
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
function removeConnection(connection: Connection) {
  void confirmAction({
    title: t('app.removeNamed', { name: connection.name }),
    description: t('app.removeConnectionDescription'),
    danger: true,
    button: t('app.removeConnection'),
    submit: async () => {
      await write(`/api/connections/${segment(connection.id)}`, 'DELETE')
      await workspace.reload().catch(notify.error)
    },
  })
}
function removeRuntime(runtime: Runtime) {
  void confirmAction({
    title: t('app.removeNamed', { name: runtime.name }),
    description: t('app.removeRuntimeDescription'),
    danger: true,
    button: t('app.removeRuntime'),
    submit: async () => {
      await write(`/api/runtimes/${segment(runtime.id)}`, 'DELETE')
      await workspace.reload().catch(notify.error)
    },
  })
}
async function resetPairing(connection: Connection) {
  const context = apiContext()
  let url = ''
  const confirmed = await confirmAction({
    title: t('app.resetPairingTitle', { name: connection.name }),
    description: t('app.resetPairingDescription'),
    danger: true,
    button: t('app.resetPairing'),
    submit: async () => {
      const { code } = await api<{ code: string }>(
        `/api/connections/${segment(connection.id)}/reset-pairing`,
        { method: 'POST' },
        context,
      )
      url = pairingLink(context.base, code)
    },
  })
  if (confirmed) void showPairing(url)
}
function connectionItems(connection: Connection): DropdownMenuItem[][] {
  return [
    [
      {
        label: t('app.addRuntimeMenu'),
        icon: 'i-lucide-plus',
        onSelect: () => editConnection(connection, { addRuntimeOnOpen: true }),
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
          @click="editConnection(connection, { addRuntimeOnOpen: true })"
        >
          {{ t('app.addRuntime') }}
        </UButton>
        <UCollapsible
          v-for="{ runtime, listing } in runtimes"
          :key="runtime.id"
          :open="expanded === runtime.id"
          class="runtime-card rounded-md border border-default"
          @update:open="expanded = $event ? runtime.id : ''"
        >
          <div class="runtime-row flex items-center gap-1 p-1">
            <UButton
              class="runtime-expand min-w-0 flex-1 justify-start text-left"
              color="neutral"
              variant="ghost"
              :icon="expanded === runtime.id ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'"
              :aria-expanded="expanded === runtime.id"
            >
              <span class="flex min-w-0 flex-col">
                <span class="truncate">{{ runtime.name }}</span>
                <span class="flex min-w-0 gap-2 text-xs font-normal text-muted">
                  <span class="runtime-address truncate">
                    {{
                      connection.transport === 'ssh'
                        ? connection.target
                        : transportLabel(connection.transport)
                    }}
                  </span>
                  <span
                    v-if="listing?.serverVersion"
                    class="runtime-version min-w-0 truncate"
                    :title="`${runtimeKind(runtime.runtime)} ${listing.serverVersion}`"
                  >
                    {{ runtimeKind(runtime.runtime) }} {{ listing.serverVersion }}
                  </span>
                </span>
              </span>
            </UButton>
            <UButton
              icon="i-lucide-pencil"
              color="neutral"
              variant="ghost"
              size="sm"
              :title="t('app.editRuntimeAction')"
              :aria-label="t('app.editRuntimeAction')"
              @click.stop="editConnection(connection, { runtimeId: runtime.id })"
            />
            <UButton
              icon="i-lucide-trash"
              color="neutral"
              variant="ghost"
              size="sm"
              :title="t('app.removeRuntime')"
              :aria-label="t('app.removeRuntime')"
              @click.stop="removeRuntime(runtime)"
            />
          </div>
          <template #content>
            <div class="flex flex-col gap-2 border-t border-default p-2">
              <FeatureSkeleton
                v-if="!listing && !workspace.loadFailure"
                variant="row"
                :rows="1"
                raised
              />
              <FeatureFailure
                v-else-if="!listing"
                compact
                :message="t('app.loadFailed')"
                @retry="workspace.refresh()"
              />
              <p
                v-else-if="listing.status === 'disconnected'"
                class="runtime-error text-xs text-muted"
              >
                {{ t('app.connectionDisconnected') }}
              </p>
              <p v-else-if="listing.error" class="runtime-error text-xs text-error wrap-anywhere">
                {{ listing.error }}
              </p>
              <p v-else-if="!isReachable(listing)" class="runtime-error text-xs text-muted">
                {{ t('app.runtimeOffline') }}
              </p>
              <section v-for="space in listing?.spaces || []" :key="space.id" class="space-row">
                <header class="flex items-center gap-1">
                  <UIcon name="i-lucide-layers" class="size-3.5 flex-none text-muted" />
                  <strong class="min-w-0 flex-1 truncate text-sm font-medium">
                    {{ space.name }}
                  </strong>
                  <UButton
                    icon="i-lucide-square-plus"
                    color="neutral"
                    variant="ghost"
                    size="xs"
                    :title="t('app.newWindow')"
                    :aria-label="t('app.newWindow')"
                    :disabled="!isReachable(listing)"
                    @click="tree.newWindow(runtime.id, space.id)"
                  />
                  <UButton
                    icon="i-lucide-pencil"
                    color="neutral"
                    variant="ghost"
                    size="xs"
                    :title="t('app.renameSpace')"
                    :aria-label="t('app.renameSpace')"
                    :disabled="!isReachable(listing)"
                    @click="tree.renameSpace(runtime.id, space.id)"
                  />
                  <UButton
                    icon="i-lucide-x"
                    color="neutral"
                    variant="ghost"
                    size="xs"
                    :title="t('app.closeSpace')"
                    :aria-label="t('app.closeSpace')"
                    :disabled="!isReachable(listing)"
                    @click="tree.closeSpace(runtime.id, space.id)"
                  />
                </header>
                <div
                  v-for="window in space.terminals"
                  :key="window.id"
                  class="window-row flex items-center gap-2 ps-5"
                >
                  <StatusDot
                    class="flex-none"
                    :status="shownStatus(window.status, window.id)"
                    :pulse="
                      workspace.freshStatuses &&
                      isReachable(listing) &&
                      needsAttention(shownStatus(window.status, window.id))
                    "
                    :title="statusLabel(shownStatus(window.status, window.id))"
                  />
                  <WindowTitle :window="window" class="min-w-0 flex-1 text-sm" />
                  <WindowActionsMenu :window="{ terminalId: window.id }" />
                </div>
              </section>
              <UButton
                class="runtime-new-space self-start"
                icon="i-lucide-plus"
                color="neutral"
                variant="ghost"
                size="sm"
                :disabled="!isReachable(listing)"
                @click="tree.newSpace(runtime.id)"
              >
                {{ t('app.newSpace') }}
              </UButton>
            </div>
          </template>
        </UCollapsible>
      </section>
    </template>
  </USlideover>
</template>
