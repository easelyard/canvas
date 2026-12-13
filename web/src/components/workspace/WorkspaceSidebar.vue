<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { createReusableTemplate } from '@vueuse/core'
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import USlideover from '@nuxt/ui/components/Slideover.vue'
import { apiRevision } from '../../api/api'
import BrandMark from '../BrandMark.vue'
import { useCanvasScene } from '../../composables/canvas/scene/scene'
import InstancePicker from '../instances/InstancePicker.vue'
import { activeInstanceId } from '../../composables/instances/instances'
import { notify } from '../../composables/notify'
import { contentFontReady } from '../../composables/settings/content-font'
import type { Canvas, Connection } from '../../api/types'
import { useDnd } from '../../composables/workspace/dnd'
import { canvasAgents } from '../../utils/workspace/canvas-agents'
import {
  connectionResources,
  runtimeStatus,
  type CanvasIndicator,
} from '../../utils/workspace/canvas-status'
import {
  connectionAddress,
  runtimeKind,
  transportIcon,
} from '../../utils/workspace/connection-display'
import { useAssets } from '../../composables/files/assets'
import { useAutomation } from '../../composables/workspace/automation'
import type { FeaturePage } from '../../stores/shell'
import CanvasNavItem from './CanvasNavItem.vue'
import { editCanvasName, editConnection } from '../../composables/workspace/dialogs'
import SidebarList from './SidebarList.vue'
import '../../assets/css/sidebar.css'

// Where to go: the working set, every canvas, and the connections behind them.
const { t } = useI18n()
const [DefineNavigation, ReuseNavigation] = createReusableTemplate()
const scene = useCanvasScene()
const { workspace, session, shell, view } = scene
const current = computed(() => (shell.featurePage ? undefined : scene.route.canvasId.value))
function openPage(feature: FeaturePage['feature']) {
  shell.sidebarOpen = false
  void scene.reveal.openFeaturePage(feature)
}
// Unread Assets count on their row, with the breathing dot of a finished agent.
const assets = useAssets()
const assetsIndicator = computed<CanvasIndicator | undefined>(() =>
  assets.unread.value ? { count: assets.unread.value, status: 'done' } : undefined,
)
// Automation's row counts the sessions that run, with an agent's dot: asking while a request waits
// for a person, at work, idle, or none.
const automation = useAutomation()
const prompts = computed(() => automation.summary.value?.prompts.length ?? 0)
const hidden = computed(() => (contentFontReady.value && shell.cardMaximized) || undefined)

/** One agent list is open at a time. */
const openAgents = ref('')
const agentList = (key: string) => ({
  open: openAgents.value === key,
  'onUpdate:open': (open: boolean) => {
    if (open) openAgents.value = key
    else if (openAgents.value === key) openAgents.value = ''
  },
})
watch([current, apiRevision, () => shell.sidebarDrawer], () => {
  openAgents.value = ''
})
watch(
  () => shell.sidebarOpen,
  (open) => {
    if (!open) openAgents.value = ''
    else {
      scene.menus.display.value = scene.menus.canvas.value = scene.menus.create.value = false
      scene.menus.featureMenu.value = ''
    }
  },
)
watch(
  [scene.menus.display, scene.menus.canvas, scene.menus.create, scene.menus.featureMenu],
  (menus) => {
    if (menus.some(Boolean)) shell.sidebarOpen = false
  },
)

const resourcesOf = (connection: Connection) =>
  connectionResources(connection.id, workspace.runtimes, workspace.resources)
/** A quieted terminal reports nothing here, and so do the agents of a quieted canvas. */
const dnd = useDnd()
function agentsOf(canvas?: Canvas, resources = workspace.resources) {
  return canvasAgents(
    canvas,
    resources,
    view.order,
    (runtimeId, windowId) =>
      dnd.windowMuted(runtimeId, windowId) || (!!canvas && dnd.canvasMuted(canvas.id)),
  )
}
/** The working set's own quiet hides its agents' statuses; the terminals' cards stay real. */
function workingSetAgents() {
  const entries = workspace.workingSetEntries
  return dnd.canvasMuted('working-set')
    ? entries.map((agent) => ({ ...agent, status: 'unknown' as const }))
    : entries
}
/** The section label counts the machines that have no online runtime; partials are not offline. */
const offlineLabel = computed(() => {
  const offline = workspace.orderedConnections.filter((connection) => {
    const state = workspace.connectionHealth[connection.id]?.state
    return state === 'failed' || state === 'offline' || state === 'unconfigured'
  }).length
  return offline ? `· ${t('app.connectionsOffline', offline)}` : ''
})
/** What the address is, how many windows it holds, then one line per runtime and its version. */
function connectionTitle(connection: Connection) {
  const summary = workspace.connectionHealth[connection.id]
  const lines = [
    `${connection.name} · ${connectionAddress(connection)} · ${t('app.windowCount', summary?.windows ?? 0)}`,
  ]
  for (const runtime of workspace.runtimes.filter((item) => item.connectionId === connection.id)) {
    const listing = workspace.resources.find((item) => item.id === runtime.id)
    const status = runtimeStatus(listing)
    if (status.state === 'online') {
      const version = listing?.serverVersion
      lines.push(`${runtime.name}: ${runtimeKind(runtime.runtime)}${version ? ` ${version}` : ''}`)
    } else {
      const word =
        status.state === 'failed'
          ? t('app.connectionFailed')
          : status.state === 'offline'
            ? t('app.connectionOffline')
            : t('app.checkingConnection')
      lines.push(`${runtime.name}: ${word}${status.reason ? ` (${status.reason})` : ''}`)
    }
  }
  return lines.join('\n')
}
function showConnection(id: string) {
  shell.connectionsOpen = false
  void scene.visit('overview', { fitNodeId: `connection:${id}` })
}
async function newCanvas() {
  shell.sidebarOpen = false
  const created = await editCanvasName()
  if (created) void scene.visit(created)
}
function addConnection() {
  shell.sidebarOpen = false
  void editConnection()
}
</script>

<template>
  <DefineNavigation>
    <div class="sidebar-navigation">
      <div class="sidebar-scroll">
        <template v-if="view.features.length">
          <div class="nav-section-label">
            <span>{{ t('app.features') }}</span>
          </div>
          <nav class="feature-nav" :aria-label="t('app.features')">
            <CanvasNavItem
              v-if="view.features.includes('working-set')"
              class="feature-nav-item"
              icon="i-lucide-clock-fading"
              :fresh="workspace.freshStatuses"
              :name="t('app.workingSet')"
              :active="current === 'working-set'"
              :indicator="workspace.workingSetIndicator"
              v-bind="agentList('working-set')"
              :agents="workingSetAgents"
              :actions-available="scene.reveal.available.value"
              @go="(target) => scene.reveal.goTo('working-set', target)"
              @select="scene.visit('working-set')"
            />
            <CanvasNavItem
              v-if="view.features.includes('assets')"
              class="feature-nav-item"
              icon="i-lucide-package"
              :name="t('assets.title')"
              :active="shell.featurePage?.feature === 'assets'"
              :indicator="assetsIndicator"
              :detail="assets.unread.value ? t('assets.unread', assets.unread.value) : undefined"
              :fresh="workspace.freshStatuses"
              :agents="() => []"
              @select="openPage('assets')"
            />
            <CanvasNavItem
              v-if="view.features.includes('automation')"
              class="feature-nav-item"
              icon="i-lucide-bot"
              :name="t('automation.title')"
              :active="shell.featurePage?.feature === 'automation'"
              :indicator="automation.indicator.value"
              :detail="prompts ? t('automation.waiting', prompts) : undefined"
              :fresh="workspace.freshStatuses"
              :agents="() => []"
              @select="openPage('automation')"
            />
          </nav>
          <div class="sidebar-divider" role="separator" />
        </template>
        <div class="nav-section-label">
          <span>{{ t('app.canvases') }}</span>
          <UButton
            icon="i-lucide-plus"
            color="neutral"
            variant="ghost"
            :size="shell.sidebarDrawer ? 'xl' : 'xs'"
            :title="t('app.newCanvas')"
            :aria-label="t('app.newCanvas')"
            @click="newCanvas"
          />
        </div>
        <nav class="canvas-nav" :aria-label="t('app.canvases')">
          <CanvasNavItem
            class="canvas-nav-item"
            icon="i-lucide-layout-grid"
            :fresh="workspace.freshStatuses"
            :name="t('app.overview')"
            :active="current === 'overview'"
            :indicator="workspace.indicators.overview"
            v-bind="agentList('overview')"
            :agents="() => agentsOf()"
            :actions-available="scene.reveal.available.value"
            @go="(target) => scene.reveal.goTo('overview', target)"
            @select="scene.visit('overview')"
          />
          <SidebarList
            :key="activeInstanceId"
            :items="workspace.orderedCanvases"
            @reorder="(ids) => workspace.rememberSidebarOrder('canvases', ids)"
          >
            <template #default="{ item: canvas, hint }">
              <CanvasNavItem
                class="canvas-nav-item"
                icon="i-lucide-panels-top-left"
                :fresh="workspace.freshStatuses"
                :name="canvas.name"
                :active="current === canvas.id"
                :indicator="workspace.indicators[canvas.id]"
                v-bind="agentList(canvas.id)"
                :agents="() => agentsOf(canvas)"
                :actions-available="scene.reveal.available.value"
                :aria-description="hint"
                aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
                @go="(target) => scene.reveal.goTo(canvas.id, target)"
                @select="scene.visit(canvas.id)"
              />
            </template>
          </SidebarList>
        </nav>
      </div>
      <div class="sidebar-pinned">
        <div class="sidebar-divider" role="separator" />
        <div class="nav-section-label">
          <span>
            {{ t('app.connections') }}
            <span v-if="offlineLabel" class="nav-section-count">
              {{ offlineLabel }}
            </span>
          </span>
          <UButton
            icon="i-lucide-plus"
            color="neutral"
            variant="ghost"
            :size="shell.sidebarDrawer ? 'xl' : 'xs'"
            :title="t('app.addConnection')"
            :aria-label="t('app.addConnection')"
            @click="addConnection"
          />
        </div>
      </div>
      <div class="connection-nav">
        <SidebarList
          :key="activeInstanceId"
          :items="workspace.orderedConnections"
          @reorder="(ids) => workspace.rememberSidebarOrder('connections', ids)"
        >
          <template #default="{ item: connection, hint }">
            <CanvasNavItem
              class="connection-nav-item"
              :icon="transportIcon(connection.transport)"
              :fresh="workspace.freshStatuses"
              :name="connection.name"
              :title="connectionTitle(connection)"
              :health="workspace.connectionHealth[connection.id]"
              v-bind="agentList(`connection:${connection.id}`)"
              :agents="() => agentsOf(undefined, resourcesOf(connection))"
              :actions-available="scene.reveal.available.value"
              :aria-description="hint"
              aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
              @go="(target) => scene.reveal.goTo('overview', target)"
              @select="showConnection(connection.id)"
            />
          </template>
        </SidebarList>
      </div>
    </div>
    <div class="sidebar-footer">
      <InstancePicker
        v-model:menu-open="shell.accountMenuOpen"
        :username="session.username"
        :before-change="session.canLeave"
        @account="shell.accountOpen = true"
        @sign-out="session.logout().catch(notify.error)"
      />
      <UButton
        class="sidebar-settings"
        icon="i-lucide-settings"
        color="neutral"
        variant="ghost"
        :size="shell.mobile ? 'xl' : 'sm'"
        :title="t('common.settings')"
        :aria-label="t('common.settings')"
        :disabled="!workspace.settings"
        @click="scene.dialogs.settings"
      />
    </div>
  </DefineNavigation>
  <!-- A drawer on small screens and beside a fullscreen canvas; a fixed column otherwise. -->
  <USlideover
    v-if="shell.sidebarDrawer"
    v-model:open="shell.sidebarOpen"
    side="left"
    :title="t('app.canvases')"
    :description="t('app.openCanvasList')"
    :ui="{
      overlay: 'top-[var(--window-controls-height)]',
      content:
        'top-[var(--window-controls-height)] w-[min(280px,calc(var(--ui-viewport-width)*0.85))]',
    }"
  >
    <template #content>
      <aside id="canvas-sidebar" class="sidebar sidebar-open">
        <BrandMark :size="24">
          <UButton
            class="sidebar-close ms-auto"
            icon="i-lucide-x"
            color="neutral"
            variant="ghost"
            size="xl"
            :aria-label="t('app.closeCanvasList')"
            @click="shell.sidebarOpen = false"
          />
        </BrandMark>
        <ReuseNavigation />
      </aside>
    </template>
  </USlideover>
  <aside v-else id="canvas-sidebar" class="sidebar" :inert="hidden" :aria-hidden="hidden">
    <ReuseNavigation />
  </aside>
</template>
