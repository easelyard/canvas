<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useMediaQuery } from '@vueuse/core'
import UButton from '@nuxt/ui/components/Button.vue'
import UDropdownMenu, { type DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue'
import UIcon from '@nuxt/ui/components/Icon.vue'
import UInput from '@nuxt/ui/components/Input.vue'
import USlideover from '@nuxt/ui/components/Slideover.vue'
import { write, segment } from '../../api/api'
import { useCanvasScene } from '../../composables/canvas/scene/scene'
import { menuUiFor } from '../../composables/canvas/card-surface'
import { usePointerDismiss } from '../../composables/pointer-dismiss'
import { statusLabel } from '../../utils/status'
import FeatureEmpty from '../FeatureEmpty.vue'
import FeatureFailure from '../FeatureFailure.vue'
import FeatureSkeleton from '../FeatureSkeleton.vue'
import StatusDot from '../StatusDot.vue'
import ConnectionHealth from './ConnectionHealth.vue'
import WindowActionsMenu from './WindowActionsMenu.vue'
import WindowTitle from './WindowTitle.vue'
import type {
  Connection,
  ProgramStatus,
  Runtime,
  RuntimeResource,
  SpaceResource,
} from '../../api/types'
import {
  connectionAddress,
  runtimeMeta,
  runtimeVersion,
  transportIcon,
} from '../../utils/workspace/connection-display'
import { filterConnectionTree } from '../../utils/workspace/connection-tree'
import {
  needsAttention,
  runtimeStatus,
  type ConnectionSummary,
} from '../../utils/workspace/canvas-status'
import { confirmAction, editConnection } from '../../composables/workspace/dialogs'
import { useDnd } from '../../composables/workspace/dnd'
import { useTreeActions } from '../../composables/workspace/tree-actions'

// Connections group the machines. Their runtime cards keep each native workspace visible at once.
const { t, n } = useI18n()
const scene = useCanvasScene()
const { workspace, shell } = scene
const dnd = useDnd()
const tree = useTreeActions()
/** The phone width at which the panel takes the whole viewport instead of its 380px column. */
const fullWidth = useMediaQuery('(max-width: 480px)')
const query = ref('')
const searching = computed(() => !!query.value.trim())

const collapsedRuntimes = ref(new Set<string>())
/** Spaces open by default, so only the closed ones are remembered. */
const collapsedSpaces = ref(new Set<string>())
const spaceKey = (runtimeId: string, spaceId: string) => `${runtimeId}/${spaceId}`
const spaceOpen = (runtimeId: string, spaceId: string) =>
  searching.value || !collapsedSpaces.value.has(spaceKey(runtimeId, spaceId))
function toggleSet(set: typeof collapsedRuntimes, key: string, open: boolean) {
  const next = new Set(set.value)
  if (open) next.add(key)
  else next.delete(key)
  set.value = next
}
function runtimeOpen(id: string) {
  return searching.value || !collapsedRuntimes.value.has(id)
}
function setRuntimeOpen(id: string, open: boolean) {
  if (!searching.value) toggleSet(collapsedRuntimes, id, !open)
}
function setSpaceOpen(runtimeId: string, spaceId: string, open: boolean) {
  if (!searching.value) toggleSet(collapsedSpaces, spaceKey(runtimeId, spaceId), !open)
}

const runtimeGroupId = (id: string) => `connections-runtime-${id}`
const connectionHeadingId = (id: string) => `connections-heading-${id}`
const spaceGroupId = (runtimeId: string, spaceId: string) =>
  `connections-space-${runtimeId}-${spaceId}`

const branches = computed(() =>
  filterConnectionTree(
    workspace.orderedConnections,
    workspace.runtimes,
    workspace.resources,
    query.value,
    dnd.windowMuted,
  ),
)

/** One open menu at a time; Escape closes it before it reaches the search or the panel. */
const openMenu = ref('')
const connectionMenuKey = (id: string) => `connection:${id}`
const runtimeMenuKey = (id: string) => `runtime:${id}`
const spaceMenuKey = (runtimeId: string, spaceId: string) => `space:${runtimeId}/${spaceId}`
const menuOpen = (key: string) => openMenu.value === key
const spaceMenuOpen = (runtimeId: string, spaceId: string) =>
  menuOpen(spaceMenuKey(runtimeId, spaceId))
function setMenuOpen(key: string, open: boolean) {
  if (open) openMenu.value = key
  else if (openMenu.value === key) openMenu.value = ''
}
/** Desktop keeps its slot but shows the ellipsis on hover; a touch layout never hides it. */
function menuTriggerClass(key: string) {
  if (shell.mobile) return ''
  return menuOpen(key)
    ? 'opacity-100'
    : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'
}

/**
 * A dialog takes the menu item that opened it with it. The row's own trigger stays; the dialog
 * hands focus back to it, so it must receive it before the menu closes.
 */
const triggers = new Map<string, HTMLElement>()
function setTrigger(key: string, target: unknown) {
  const element =
    target instanceof HTMLElement ? target : (target as { $el?: unknown } | undefined)?.$el
  if (element instanceof HTMLElement) triggers.set(key, element)
  else triggers.delete(key)
}
function openDialog(key: string, action: () => unknown) {
  triggers.get(key)?.focus({ preventScroll: true })
  void action()
}

const NO_HEALTH: ConnectionSummary = {
  state: 'unconfigured',
  total: 0,
  online: 0,
  failed: 0,
  windows: 0,
  status: null,
}
const healthOf = (connection: Connection) => workspace.connectionHealth[connection.id] ?? NO_HEALTH
/** The word the connection's meta line carries whenever the glyphs alone would be too quiet. */
function connectionHealthWord(summary: ConnectionSummary) {
  if (summary.state === 'partial')
    return t('app.connectionPartial', { online: summary.online, total: summary.total })
  if (summary.state === 'failed') return t('app.connectionFailed')
  if (summary.state === 'offline') return t('app.connectionOffline')
  if (summary.state === 'connecting') return t('app.checkingConnection')
  if (summary.state === 'unconfigured') return t('app.connectionUnconfigured')
  return ''
}

const isOnline = (resource?: RuntimeResource) => runtimeStatus(resource).state === 'online'
function runtimeDotState(resource?: RuntimeResource): ProgramStatus {
  const state = runtimeStatus(resource).state
  if (state === 'failed') return 'error'
  if (state === 'online') return runtimeStatus(resource).status ?? 'unknown'
  return 'unknown'
}
function runtimeDotLabel(resource?: RuntimeResource) {
  const state = runtimeStatus(resource).state
  if (state === 'failed') return t('app.runtimeNotResponding')
  if (state === 'offline') return t('app.runtimeOffline')
  if (state === 'connecting') return t('app.checkingConnection')
  return statusLabel(runtimeStatus(resource).status ?? 'unknown')
}
function runtimeWindowCount(resource?: RuntimeResource) {
  return resource?.spaces.reduce((count, space) => count + space.windows.length, 0) ?? 0
}
const versionOf = (resource?: RuntimeResource) => runtimeVersion(resource?.serverVersion)
const versionMissing = (resource?: RuntimeResource) => !resource?.serverVersion?.trim()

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
function openWindow(runtimeId: string, windowId: string) {
  shell.connectionsOpen = false
  void scene.reveal.goToWindow({ runtimeId, windowId })
}

function connectionItems(connection: Connection): DropdownMenuItem[][] {
  const key = connectionMenuKey(connection.id)
  return [
    [
      {
        label: t('app.addRuntimeMenu'),
        icon: 'i-lucide-plus',
        onSelect: () =>
          openDialog(key, () => editConnection(connection, { addRuntimeOnOpen: true })),
      },
      {
        label: t('app.editConnectionAction'),
        icon: 'i-lucide-pencil',
        onSelect: () => openDialog(key, () => editConnection(connection)),
      },
    ],
    [
      {
        label: t('app.removeConnectionAction'),
        icon: 'i-lucide-trash',
        color: 'error',
        onSelect: () => openDialog(key, () => removeConnection(connection)),
      },
    ],
  ]
}
function runtimeItems(
  connection: Connection,
  runtime: Runtime,
  resource?: RuntimeResource,
): DropdownMenuItem[][] {
  const key = runtimeMenuKey(runtime.id)
  return [
    [
      {
        label: t('app.newSpaceAction'),
        icon: 'i-lucide-plus',
        disabled: !isOnline(resource),
        onSelect: () => tree.newSpace(runtime.id),
      },
      {
        label: t('app.editRuntimeAction'),
        icon: 'i-lucide-pencil',
        onSelect: () => openDialog(key, () => editConnection(connection)),
      },
    ],
  ]
}
function spaceItems(
  runtime: Runtime,
  space: SpaceResource,
  resource?: RuntimeResource,
): DropdownMenuItem[][] {
  const key = spaceMenuKey(runtime.id, space.id)
  const online = isOnline(resource)
  return [
    [
      {
        label: t('app.newWindowAction'),
        icon: 'i-lucide-square-plus',
        disabled: !online,
        onSelect: () => openDialog(key, () => tree.newWindow(runtime.id, space.id)),
      },
      {
        label: t('app.renameSpaceAction'),
        icon: 'i-lucide-pencil',
        disabled: !online,
        onSelect: () => openDialog(key, () => tree.renameSpace(runtime.id, space.id)),
      },
    ],
    [
      {
        label: t('app.closeSpaceAction'),
        icon: 'i-lucide-x',
        color: 'error',
        disabled: !online,
        onSelect: () => openDialog(key, () => tree.closeSpace(runtime.id, space.id)),
      },
    ],
  ]
}
const connectionMenus = computed(
  () =>
    new Map(
      branches.value.map((branch) => [branch.connection.id, connectionItems(branch.connection)]),
    ),
)
const runtimeMenus = computed(
  () =>
    new Map(
      branches.value.flatMap((branch) =>
        branch.runtimes.map((runtime) => [
          runtime.runtime.id,
          runtimeItems(branch.connection, runtime.runtime, runtime.resource),
        ]),
      ),
    ),
)
const spaceMenus = computed(
  () =>
    new Map(
      branches.value.flatMap((branch) =>
        branch.runtimes.flatMap((runtime) =>
          runtime.spaces.map((space) => [
            spaceKey(runtime.runtime.id, space.space.id),
            spaceItems(runtime.runtime, space.space, runtime.resource),
          ]),
        ),
      ),
    ),
)
const connectionMenu = (id: string) => connectionMenus.value.get(id) ?? []
const runtimeMenu = (id: string) => runtimeMenus.value.get(id) ?? []
const spaceMenu = (runtimeId: string, spaceId: string) =>
  spaceMenus.value.get(spaceKey(runtimeId, spaceId)) ?? []
const rowMenuUi = (items: DropdownMenuItem[][]) => menuUiFor({ content: 'min-w-[180px]' }, items)

/** A press elsewhere closes the panel and keeps the focus that press gave. */
let clickedOutside = false
/** The header's own toggle is not leaving: one press must not close and reopen the panel. */
function insideToggle(target: EventTarget | null | undefined) {
  return target instanceof Element && !!target.closest('[data-connections-toggle]')
}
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
    outside: (event) => {
      // A window's menu opens over the panel, outside its element: choosing from it is not
      // leaving.
      if (insideToggle(event.target)) return false
      return !event.composedPath().some((item) => item instanceof Element && item.role === 'menu')
    },
  },
)
const content = {
  // Focus returning to a menu's trigger is not a reason to close.
  onFocusOutside: (event: Event) => event.preventDefault(),
  onPointerDownOutside(event: Event) {
    // The dialog would dismiss on the toggle's own press; the toggle then reopens it. The event
    // that reaches here is dispatched on the original target.
    if (insideToggle(event.target)) {
      event.preventDefault()
      return
    }
    clickedOutside = true
  },
  // Escape closes an open menu first (its own layer), then clears a search, then the panel.
  onEscapeKeyDown(event: Event) {
    if (!query.value.trim()) return
    event.preventDefault()
    query.value = ''
  },
  // The panel itself takes focus; its search is the first thing a reader reaches from there.
  onOpenAutoFocus(event: Event) {
    event.preventDefault()
    if (event.target instanceof HTMLElement) event.target.focus({ preventScroll: true })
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

/** Its own trigger stays in the panel; the dialog returns focus there when it closes. */
function openAddConnection(event: MouseEvent) {
  if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus({ preventScroll: true })
  void editConnection()
}

const panelClass = computed(() =>
  [
    'connections-panel max-w-none sm:max-w-none',
    shell.narrow
      ? 'top-[var(--window-controls-height)]'
      : 'top-[max(var(--window-controls-height),var(--app-header-height))]',
    // A phone gets the whole viewport up to 480px; between there and the modal switch it keeps
    // the panel column so a narrow desktop still reads like a panel.
    fullWidth.value ? 'w-full' : 'w-[min(380px,var(--ui-viewport-width))]',
  ].join(' '),
)
const panelUi = computed(() => ({
  overlay: 'top-[var(--window-controls-height)]',
  content: panelClass.value,
  body: 'flex min-h-0 flex-1 flex-col overflow-hidden p-0',
  title: 'text-base',
}))
</script>

<template>
  <USlideover
    v-model:open="shell.connectionsOpen"
    side="right"
    :title="t('app.connectionsWindows')"
    :modal="shell.narrow"
    :overlay="shell.narrow"
    :content="content"
    :ui="panelUi"
  >
    <template #actions>
      <UButton
        icon="i-lucide-plus"
        color="neutral"
        variant="ghost"
        :size="shell.mobile ? 'xl' : 'sm'"
        :title="t('app.addConnection')"
        :aria-label="t('app.addConnection')"
        @click="openAddConnection"
      />
    </template>
    <template #body>
      <div class="connections-search">
        <UInput
          v-model="query"
          icon="i-lucide-search"
          :size="shell.mobile ? 'xl' : 'sm'"
          :placeholder="t('app.searchPlaceholder')"
          :aria-label="t('app.searchConnections')"
          class="w-full"
        >
          <template v-if="query" #trailing>
            <UButton
              icon="i-lucide-x"
              color="neutral"
              variant="ghost"
              size="xs"
              :title="t('app.clearSearch')"
              :aria-label="t('app.clearSearch')"
              @click="query = ''"
            />
          </template>
        </UInput>
      </div>
      <div class="connections-body" :class="{ touch: shell.mobile }">
        <FeatureSkeleton
          v-if="!workspace.state && !workspace.loadFailure"
          variant="row"
          :rows="4"
          raised
        />
        <FeatureFailure
          v-else-if="!workspace.state"
          :message="t('app.loadFailed')"
          @retry="workspace.refresh()"
        />
        <FeatureEmpty
          v-else-if="!workspace.orderedConnections.length && !searching"
          class="flex-1"
          icon="i-lucide-server"
          :title="t('app.noConnections')"
        />
        <template v-else>
          <p
            v-if="searching && !branches.length"
            class="connections-no-matches text-xs text-muted"
            role="status"
          >
            {{ t('app.noMatches') }}
          </p>
          <section
            v-for="branch in branches"
            :key="branch.connection.id"
            class="connection-group"
            :aria-labelledby="connectionHeadingId(branch.connection.id)"
          >
            <header class="tree-row connection-row group">
              <UIcon
                :name="transportIcon(branch.connection.transport)"
                class="size-[16px] shrink-0 text-dimmed"
              />
              <div class="connection-body min-w-0 flex-1">
                <h2
                  :id="connectionHeadingId(branch.connection.id)"
                  class="truncate text-sm font-medium text-default"
                  :title="branch.connection.name"
                >
                  {{ branch.connection.name }}
                </h2>
                <span class="flex min-w-0 items-center gap-1 text-xs text-muted">
                  <span class="truncate" :title="connectionAddress(branch.connection)">
                    {{ connectionAddress(branch.connection) }}
                  </span>
                  <span
                    class="flex-none text-2xs tabular-nums text-dimmed"
                    :title="t('app.windowCount', healthOf(branch.connection).windows)"
                  >
                    {{ n(healthOf(branch.connection).windows) }}
                  </span>
                  <span
                    v-if="connectionHealthWord(healthOf(branch.connection))"
                    class="flex-none"
                    :class="
                      healthOf(branch.connection).state === 'failed' ? 'text-error' : undefined
                    "
                  >
                    {{ connectionHealthWord(healthOf(branch.connection)) }}
                  </span>
                </span>
              </div>
              <ConnectionHealth
                class="flex-none"
                :summary="healthOf(branch.connection)"
                :fresh="workspace.freshStatuses"
                :decorative="healthOf(branch.connection).state !== 'online'"
              />
              <span class="row-menu flex-none">
                <UDropdownMenu
                  :open="menuOpen(connectionMenuKey(branch.connection.id))"
                  :modal="false"
                  :items="connectionMenu(branch.connection.id)"
                  :content="{ side: 'bottom', align: 'end', sideOffset: 4 }"
                  :ui="rowMenuUi(connectionMenu(branch.connection.id))"
                  @update:open="
                    (open: boolean) => setMenuOpen(connectionMenuKey(branch.connection.id), open)
                  "
                >
                  <UButton
                    :active="menuOpen(connectionMenuKey(branch.connection.id))"
                    :ref="
                      (target: unknown) =>
                        setTrigger(connectionMenuKey(branch.connection.id), target)
                    "
                    class="transition-opacity motion-reduce:transition-none"
                    :class="menuTriggerClass(connectionMenuKey(branch.connection.id))"
                    icon="i-lucide-ellipsis"
                    color="neutral"
                    variant="ghost"
                    :size="shell.mobile ? 'xl' : 'xs'"
                    :title="t('app.connectionActions')"
                    :aria-label="t('app.connectionActions')"
                  />
                </UDropdownMenu>
              </span>
            </header>
            <div class="connection-branch">
              <div v-if="!branch.runtimes.length" class="connection-empty-runtimes">
                <span class="text-xs text-muted">{{ t('app.noRuntimes') }}</span>
                <UButton
                  color="neutral"
                  variant="ghost"
                  size="xs"
                  icon="i-lucide-plus"
                  :label="t('app.addRuntime')"
                  @click="
                    openDialog(connectionMenuKey(branch.connection.id), () =>
                      editConnection(branch.connection, { addRuntimeOnOpen: true }),
                    )
                  "
                />
              </div>
              <template v-for="treeRuntime in branch.runtimes" :key="treeRuntime.runtime.id">
                <section class="runtime-card">
                  <div class="tree-row runtime-row group">
                    <button
                      type="button"
                      class="runtime-expand row-main"
                      :aria-expanded="runtimeOpen(treeRuntime.runtime.id)"
                      :aria-controls="
                        runtimeOpen(treeRuntime.runtime.id)
                          ? runtimeGroupId(treeRuntime.runtime.id)
                          : undefined
                      "
                      @click="
                        setRuntimeOpen(treeRuntime.runtime.id, !runtimeOpen(treeRuntime.runtime.id))
                      "
                      @keydown.right.prevent="setRuntimeOpen(treeRuntime.runtime.id, true)"
                      @keydown.left.prevent="setRuntimeOpen(treeRuntime.runtime.id, false)"
                    >
                      <UIcon
                        name="i-lucide-chevron-right"
                        class="twistie size-4 shrink-0 text-dimmed"
                        :class="{ open: runtimeOpen(treeRuntime.runtime.id) }"
                      />
                      <UIcon
                        :name="
                          treeRuntime.runtime.runtime === 'hc'
                            ? 'i-lucide-terminal-square'
                            : 'i-lucide-panels-top-left'
                        "
                        class="size-4 shrink-0 text-dimmed"
                      />
                      <span class="connection-body min-w-0 flex-1">
                        <span class="flex min-w-0 items-center gap-1">
                          <span
                            class="truncate text-xs font-medium text-toned"
                            :title="treeRuntime.runtime.name"
                          >
                            {{ treeRuntime.runtime.name }}
                          </span>
                          <span
                            class="flex-none text-2xs tabular-nums text-dimmed"
                            :title="t('app.windowCount', runtimeWindowCount(treeRuntime.resource))"
                          >
                            {{ n(runtimeWindowCount(treeRuntime.resource)) }}
                          </span>
                        </span>
                        <span
                          class="truncate text-2xs text-dimmed"
                          :title="runtimeMeta(treeRuntime.runtime)"
                        >
                          {{ runtimeMeta(treeRuntime.runtime) }}
                        </span>
                      </span>
                      <StatusDot
                        class="flex-none"
                        :status="runtimeDotState(treeRuntime.resource)"
                        :title="runtimeDotLabel(treeRuntime.resource)"
                      />
                      <span
                        v-if="isOnline(treeRuntime.resource)"
                        class="max-w-24 flex-none truncate font-mono text-2xs text-dimmed"
                        :title="
                          versionMissing(treeRuntime.resource)
                            ? t('app.connectionVersionMissing')
                            : versionOf(treeRuntime.resource)
                        "
                      >
                        {{ versionOf(treeRuntime.resource) }}
                      </span>
                    </button>
                    <span class="row-menu flex-none">
                      <UDropdownMenu
                        :open="menuOpen(runtimeMenuKey(treeRuntime.runtime.id))"
                        :modal="false"
                        :items="runtimeMenu(treeRuntime.runtime.id)"
                        :content="{ side: 'bottom', align: 'end', sideOffset: 4 }"
                        :ui="rowMenuUi(runtimeMenu(treeRuntime.runtime.id))"
                        @update:open="
                          (open: boolean) =>
                            setMenuOpen(runtimeMenuKey(treeRuntime.runtime.id), open)
                        "
                      >
                        <UButton
                          :active="menuOpen(runtimeMenuKey(treeRuntime.runtime.id))"
                          :ref="
                            (target: unknown) =>
                              setTrigger(runtimeMenuKey(treeRuntime.runtime.id), target)
                          "
                          class="transition-opacity motion-reduce:transition-none"
                          :class="menuTriggerClass(runtimeMenuKey(treeRuntime.runtime.id))"
                          icon="i-lucide-ellipsis"
                          color="neutral"
                          variant="ghost"
                          :size="shell.mobile ? 'xl' : 'xs'"
                          :title="t('app.runtimeActions')"
                          :aria-label="t('app.runtimeActions')"
                        />
                      </UDropdownMenu>
                    </span>
                  </div>
                  <div
                    v-if="runtimeOpen(treeRuntime.runtime.id)"
                    :id="runtimeGroupId(treeRuntime.runtime.id)"
                  >
                    <FeatureSkeleton
                      v-if="!treeRuntime.resource && !workspace.loadFailure"
                      variant="row"
                      :rows="1"
                      raised
                    />
                    <FeatureFailure
                      v-else-if="!treeRuntime.resource"
                      compact
                      :message="t('app.loadFailed')"
                      @retry="workspace.refresh()"
                    />
                    <template v-else>
                      <p
                        v-if="
                          runtimeStatus(treeRuntime.resource).state === 'failed' ||
                          runtimeStatus(treeRuntime.resource).state === 'offline'
                        "
                        class="runtime-error flex items-center gap-1 text-xs"
                        :class="
                          runtimeStatus(treeRuntime.resource).state === 'failed'
                            ? 'text-error'
                            : 'text-muted'
                        "
                      >
                        <span
                          class="truncate"
                          :title="
                            runtimeStatus(treeRuntime.resource).state === 'failed'
                              ? treeRuntime.resource.error
                              : undefined
                          "
                        >
                          {{
                            runtimeStatus(treeRuntime.resource).state === 'failed'
                              ? t('app.runtimeNotResponding')
                              : t('app.runtimeOffline')
                          }}
                        </span>
                        <UButton
                          color="neutral"
                          variant="ghost"
                          size="xs"
                          :label="t('common.retry')"
                          @click="workspace.refresh()"
                        />
                      </p>
                      <div
                        v-for="treeSpace in treeRuntime.spaces"
                        :key="treeSpace.space.id"
                        class="space-group"
                      >
                        <div class="tree-row space-row group">
                          <button
                            type="button"
                            class="row-main"
                            :aria-expanded="spaceOpen(treeRuntime.runtime.id, treeSpace.space.id)"
                            :aria-controls="
                              spaceOpen(treeRuntime.runtime.id, treeSpace.space.id)
                                ? spaceGroupId(treeRuntime.runtime.id, treeSpace.space.id)
                                : undefined
                            "
                            @click="
                              setSpaceOpen(
                                treeRuntime.runtime.id,
                                treeSpace.space.id,
                                !spaceOpen(treeRuntime.runtime.id, treeSpace.space.id),
                              )
                            "
                            @keydown.right.prevent="
                              setSpaceOpen(treeRuntime.runtime.id, treeSpace.space.id, true)
                            "
                            @keydown.left.prevent="
                              setSpaceOpen(treeRuntime.runtime.id, treeSpace.space.id, false)
                            "
                          >
                            <UIcon
                              name="i-lucide-chevron-right"
                              class="twistie size-4 shrink-0 text-dimmed"
                              :class="{
                                open: spaceOpen(treeRuntime.runtime.id, treeSpace.space.id),
                              }"
                            />
                            <UIcon
                              name="i-lucide-layers"
                              class="size-[14px] shrink-0 text-dimmed"
                            />
                            <span
                              class="truncate text-xs font-medium text-muted"
                              :title="treeSpace.space.name"
                            >
                              {{ treeSpace.space.name }}
                            </span>
                            <span
                              class="flex-none text-2xs tabular-nums text-dimmed"
                              :title="t('app.windowCount', treeSpace.windows.length)"
                            >
                              {{ n(treeSpace.windows.length) }}
                            </span>
                          </button>
                          <span class="row-menu flex-none">
                            <UDropdownMenu
                              :open="spaceMenuOpen(treeRuntime.runtime.id, treeSpace.space.id)"
                              :modal="false"
                              :items="spaceMenu(treeRuntime.runtime.id, treeSpace.space.id)"
                              :content="{ side: 'bottom', align: 'end', sideOffset: 4 }"
                              :ui="rowMenuUi(spaceMenu(treeRuntime.runtime.id, treeSpace.space.id))"
                              @update:open="
                                (open: boolean) =>
                                  setMenuOpen(
                                    spaceMenuKey(treeRuntime.runtime.id, treeSpace.space.id),
                                    open,
                                  )
                              "
                            >
                              <UButton
                                :active="spaceMenuOpen(treeRuntime.runtime.id, treeSpace.space.id)"
                                :ref="
                                  (target: unknown) =>
                                    setTrigger(
                                      spaceMenuKey(treeRuntime.runtime.id, treeSpace.space.id),
                                      target,
                                    )
                                "
                                class="transition-opacity motion-reduce:transition-none"
                                :class="
                                  menuTriggerClass(
                                    spaceMenuKey(treeRuntime.runtime.id, treeSpace.space.id),
                                  )
                                "
                                icon="i-lucide-ellipsis"
                                color="neutral"
                                variant="ghost"
                                :size="shell.mobile ? 'xl' : 'xs'"
                                :title="t('app.spaceActions')"
                                :aria-label="t('app.spaceActions')"
                              />
                            </UDropdownMenu>
                          </span>
                        </div>
                        <div
                          v-if="spaceOpen(treeRuntime.runtime.id, treeSpace.space.id)"
                          :id="spaceGroupId(treeRuntime.runtime.id, treeSpace.space.id)"
                        >
                          <div
                            v-for="treeWindow in treeSpace.windows"
                            :key="treeWindow.window.id"
                            class="tree-row window-row group"
                          >
                            <button
                              type="button"
                              class="row-main min-w-0 flex-1"
                              :disabled="!isOnline(treeRuntime.resource)"
                              :title="
                                isOnline(treeRuntime.resource)
                                  ? undefined
                                  : t('app.connectionOffline')
                              "
                              @click="openWindow(treeRuntime.runtime.id, treeWindow.window.id)"
                            >
                              <StatusDot
                                class="flex-none"
                                :status="treeWindow.status"
                                :pulse="
                                  workspace.freshStatuses &&
                                  isOnline(treeRuntime.resource) &&
                                  needsAttention(treeWindow.status)
                                "
                                :title="statusLabel(treeWindow.status)"
                              />
                              <WindowTitle
                                :window="treeWindow.window"
                                class="min-w-0 flex-1 text-xs"
                              />
                            </button>
                            <WindowActionsMenu
                              :window="{
                                runtimeId: treeRuntime.runtime.id,
                                spaceId: treeSpace.space.id,
                                windowId: treeWindow.window.id,
                              }"
                            />
                          </div>
                        </div>
                      </div>
                      <div v-if="!treeRuntime.spaces.length" class="runtime-empty">
                        <UButton
                          v-if="isOnline(treeRuntime.resource)"
                          color="neutral"
                          variant="ghost"
                          size="xs"
                          icon="i-lucide-plus"
                          :label="t('app.newSpace')"
                          @click="tree.newSpace(treeRuntime.runtime.id)"
                        />
                      </div>
                    </template>
                  </div>
                </section>
              </template>
            </div>
          </section>
        </template>
      </div>
    </template>
  </USlideover>
</template>

<style scoped>
/* The search stays put; the tree below it is the one scrollport, with the gutter reserved so a
   long list never shifts the panel when it starts to scroll. */
.connections-search {
  flex: none;
  padding: 8px 12px 6px;
}
.connections-body {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  gap: 12px;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-gutter: stable both-edges;
  padding: 0 8px 8px;
}
.connections-no-matches {
  padding: 16px 8px;
  text-align: center;
}
/* The panel's group is a plain branch container; the Overview's own group keeps its card. */
.connection-group {
  border: 0;
  border-radius: 0;
  background: transparent;
  box-shadow: none;
  overflow: visible;
}
.connection-branch {
  min-width: 0;
  padding-top: 6px;
}
.connection-empty-runtimes {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px;
}
/* Connection names stay unboxed; each full-width runtime uses the former connection card surface. */
.tree-row {
  display: flex;
  align-items: center;
  min-width: 0;
  color: var(--ui-text-toned);
}
.tree-row:hover,
.tree-row:focus-within {
  background: color-mix(in oklab, var(--ui-bg-elevated) 50%, transparent);
}
.tree-row:has(:focus-visible) {
  outline: 2px solid var(--ui-primary);
  outline-offset: -2px;
}
.row-main {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  text-align: start;
}
.row-main:focus-visible {
  outline: none;
}
.connection-body {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.twistie {
  transition: transform var(--duration);
}
.twistie.open {
  transform: rotate(90deg);
}
@media (prefers-reduced-motion: reduce) {
  .twistie {
    transition: none;
  }
}
.connection-row,
.space-row,
.window-row {
  border-radius: calc(var(--ui-radius) * 1.5);
  padding-inline: 8px;
}
.connection-row {
  min-height: 42px;
}
.runtime-card {
  margin: 0 0 8px;
  overflow: hidden;
  border: 1px solid var(--ui-border);
  border-radius: calc(var(--ui-radius) * 2);
  background: var(--ui-bg);
  box-shadow: var(--card-shadow);
}
.runtime-row {
  min-height: 44px;
  padding: 4px;
}
.runtime-row:hover,
.runtime-row:focus-within {
  background: transparent;
}
.runtime-expand {
  min-height: 40px;
  flex: 1;
  padding: 2px 4px;
  border-radius: calc(var(--ui-radius) * 1.5);
}
.runtime-content {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 8px;
  border-top: 1px solid var(--ui-border);
}
.runtime-empty {
  padding: 4px;
}
.space-row {
  min-height: 30px;
  padding-left: 8px;
}
.window-row {
  min-height: 30px;
  padding-left: 24px;
}
.connections-body.touch .connection-row {
  min-height: 48px;
}
.connections-body.touch .runtime-row,
.connections-body.touch .runtime-expand {
  min-height: 48px;
}
.connections-body.touch .space-row,
.connections-body.touch .window-row {
  min-height: 44px;
}
</style>
