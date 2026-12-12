<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import UCollapsible from '@nuxt/ui/components/Collapsible.vue'
import UIcon from '@nuxt/ui/components/Icon.vue'
import USlideover from '@nuxt/ui/components/Slideover.vue'
import { write, segment } from '../../api/api'
import { useCanvasScene } from '../../composables/canvas/scene/scene'
import { usePointerDismiss } from '../../composables/pointer-dismiss'
import { statusLabel } from '../../utils/status'
import FeatureFailure from '../FeatureFailure.vue'
import FeatureSkeleton from '../FeatureSkeleton.vue'
import StatusDot from '../StatusDot.vue'
import type { ProgramStatus, Connection, RuntimeResource } from '../../api/types'
import { needsAttention } from '../../utils/workspace/canvas-status'
import { confirmAction, editConnection } from '../../composables/workspace/dialogs'
import { useDnd } from '../../composables/workspace/dnd'
import { useTreeActions } from '../../composables/workspace/tree-actions'
import WindowActionsMenu from './WindowActionsMenu.vue'
import WindowTitle from './WindowTitle.vue'

// Every connection with its spaces and windows, and the native operations on them.
const { t } = useI18n()
const scene = useCanvasScene()
const { workspace, shell } = scene
const dnd = useDnd()
const tree = useTreeActions()
/** A quieted window reads as not reported here too; its own card keeps the real details. */
const shownStatus = (status: ProgramStatus, runtimeId: string, windowId: string) =>
  dnd.windowMuted(runtimeId, windowId) ? 'unknown' : status
const expanded = ref('')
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
const resourceOf = (runtimeId: string) => workspace.resources.find((item) => item.id === runtimeId)
const runtimesOf = (connectionId: string) =>
  workspace.runtimes.filter((runtime) => runtime.connectionId === connectionId)
const online = (resource?: RuntimeResource) => resource?.status === 'online' && !resource.error
function removeConnection(connection: Connection) {
  void confirmAction({
    title: t('app.removeNamed', { name: connection.name }),
    description: t('app.removeConnectionDescription'),
    danger: true,
    button: t('app.removeConnection'),
    submit: async () => {
      await write(`/api/connections/${segment(connection.id)}`, 'DELETE')
      await workspace.reload()
    },
  })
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
        'connections-panel top-[var(--window-controls-height)] w-[min(380px,var(--ui-viewport-width))]',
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
      <UCollapsible
        v-for="connection in workspace.orderedConnections"
        :key="connection.id"
        :open="expanded === connection.id"
        class="connection-detail border-b border-default"
        @update:open="expanded = $event ? connection.id : ''"
      >
        <div class="flex items-center gap-1 p-1">
          <UButton
            class="connection-expand min-w-0 flex-1 justify-start text-left"
            color="neutral"
            variant="ghost"
            :icon="expanded === connection.id ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'"
            :aria-expanded="expanded === connection.id"
          >
            <span class="flex min-w-0 flex-col">
              <span class="truncate">{{ connection.name }}</span>
              <span class="flex min-w-0 gap-2 text-xs font-normal text-muted">
                <span class="connection-address truncate">
                  {{
                    connection.transport === 'local'
                      ? t('app.local')
                      : connection.transport === 'ssh'
                        ? connection.target
                        : t('app.canvasConnect')
                  }}
                </span>
                <span class="min-w-0 truncate">
                  {{ runtimesOf(connection.id).length }} {{ t('app.runtimesCount') }}
                </span>
              </span>
            </span>
          </UButton>
          <UButton
            icon="i-lucide-pencil"
            color="neutral"
            variant="ghost"
            size="sm"
            :title="t('app.editConnection')"
            :aria-label="t('app.editConnection')"
            @click.stop="editConnection(connection)"
          />
          <UButton
            icon="i-lucide-trash"
            color="neutral"
            variant="ghost"
            size="sm"
            :title="t('app.removeConnection')"
            :aria-label="t('app.removeConnection')"
            @click.stop="removeConnection(connection)"
          />
        </div>
        <template #content>
          <div class="flex flex-col gap-2 border-t border-default p-2">
            <p v-if="!runtimesOf(connection.id).length" class="px-1 py-2 text-xs text-muted">
              {{ t('app.noRuntimes') }}
            </p>
            <section
              v-for="runtime in runtimesOf(connection.id)"
              :key="runtime.id"
              class="flex flex-col gap-2 border-t border-default py-2"
            >
              <header class="flex min-w-0 items-center gap-2 ps-1 text-xs text-muted">
                <UIcon
                  :name="
                    runtime.runtime === 'hc'
                      ? 'i-lucide-terminal-square'
                      : 'i-lucide-panels-top-left'
                  "
                  class="size-3.5 flex-none"
                />
                <strong class="min-w-0 flex-1 truncate font-medium">{{ runtime.name }}</strong>
                <span v-if="resourceOf(runtime.id)?.serverVersion" class="truncate">
                  {{ runtime.runtime === 'hc' ? 'herdr-core' : 'herdr' }}
                  {{ resourceOf(runtime.id)!.serverVersion }}
                </span>
              </header>
              <FeatureSkeleton
                v-if="!resourceOf(runtime.id) && !workspace.loadFailure"
                variant="row"
                :rows="1"
                raised
              />
              <FeatureFailure
                v-else-if="!resourceOf(runtime.id)"
                compact
                :message="t('app.loadFailed')"
                @retry="workspace.refresh()"
              />
              <p
                v-else-if="resourceOf(runtime.id)?.error"
                class="connection-error text-xs text-error"
              >
                {{ resourceOf(runtime.id)!.error }}
              </p>
              <section
                v-for="space in resourceOf(runtime.id)?.spaces || []"
                :key="space.id"
                class="space-detail"
              >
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
                    @click="tree.newWindow(runtime.id, space.id)"
                  />
                  <UButton
                    icon="i-lucide-pencil"
                    color="neutral"
                    variant="ghost"
                    size="xs"
                    :title="t('app.renameSpace')"
                    :aria-label="t('app.renameSpace')"
                    @click="tree.renameSpace(runtime.id, space.id)"
                  />
                  <UButton
                    icon="i-lucide-x"
                    color="neutral"
                    variant="ghost"
                    size="xs"
                    :title="t('app.closeSpace')"
                    :aria-label="t('app.closeSpace')"
                    @click="tree.closeSpace(runtime.id, space.id)"
                  />
                </header>
                <div
                  v-for="window in space.windows"
                  :key="window.id"
                  class="window-detail flex items-center gap-2 ps-5"
                >
                  <StatusDot
                    class="flex-none"
                    :status="shownStatus(window.status, runtime.id, window.id)"
                    :pulse="
                      workspace.freshStatuses &&
                      online(resourceOf(runtime.id)) &&
                      needsAttention(shownStatus(window.status, runtime.id, window.id))
                    "
                    :title="statusLabel(shownStatus(window.status, runtime.id, window.id))"
                  />
                  <WindowTitle :window="window" class="min-w-0 flex-1 text-sm" />
                  <WindowActionsMenu
                    :window="{
                      runtimeId: runtime.id,
                      spaceId: space.id,
                      windowId: window.id,
                    }"
                  />
                </div>
              </section>
              <UButton
                class="connection-new-space self-start"
                icon="i-lucide-plus"
                color="neutral"
                variant="ghost"
                size="sm"
                :disabled="!resourceOf(runtime.id) || !!resourceOf(runtime.id)!.error"
                @click="tree.newSpace(runtime.id)"
              >
                {{ t('app.newSpace') }}
              </UButton>
            </section>
          </div>
        </template>
      </UCollapsible>
    </template>
  </USlideover>
</template>
