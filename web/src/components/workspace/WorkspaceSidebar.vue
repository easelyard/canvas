<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { createReusableTemplate } from '@vueuse/core'
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import USlideover from '@nuxt/ui/components/Slideover.vue'
import { apiRevision } from '../../api/api'
import CanvasControls from '../canvas/CanvasControls.vue'
import BrandMark from '../BrandMark.vue'
import { useCanvasScene } from '../../composables/canvas/scene/scene'
import InstancePicker from '../instances/InstancePicker.vue'
import { activeInstanceId } from '../../composables/instances/instances'
import { notify } from '../../composables/notify'
import type { Canvas, Connection, Runtime, RuntimeSnapshot } from '../../api/types'
import { useDnd } from '../../composables/workspace/dnd'
import { canvasAgents } from '../../utils/workspace/canvas-agents'
import { runtimeIndicator, type CanvasIndicator } from '../../utils/workspace/canvas-status'
import { connectionAddress, runtimeKind } from '../../utils/workspace/connection-display'
import { useAssets } from '../../composables/files/assets'
import { useAutomation } from '../../composables/workspace/automation'
import type { FeaturePage } from '../../stores/shell'
import CanvasNavItem from './CanvasNavItem.vue'
import { editCanvasName } from '../../composables/workspace/dialogs'
import SidebarList from './SidebarList.vue'
import '../../assets/css/sidebar.css'

// Where to go: the working set, every canvas, and the connections behind them.
const { t } = useI18n()
const router = useRouter()
const [DefineNavigation, ReuseNavigation] = createReusableTemplate()
const scene = useCanvasScene()
const { workspace, session, shell, view } = scene
const current = computed(() => (shell.featurePage ? undefined : scene.route.canvasId.value))
// An action can focus its editor before the drawer finishes closing.
function onCloseAutoFocus(event: Event) {
  const focused = document.activeElement
  if (
    focused &&
    focused !== document.body &&
    event.target instanceof Element &&
    !event.target.contains(focused)
  )
    event.preventDefault()
}
function openPage(feature: FeaturePage) {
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
const { workspaceInert } = scene.focus

/** One agent list is open at a time, and only for the row it was opened on. */
const agentScope = computed(
  () => `${current.value ?? ''}\n${apiRevision.value}\n${shell.sidebarDrawer}`,
)
const openAgents = ref({ key: '', scope: '', navigation: router.currentRoute.value })
const closeAgents = () => {
  openAgents.value = { key: '', scope: '', navigation: router.currentRoute.value }
}
const agentOpen = (key: string) =>
  openAgents.value.key === key &&
  openAgents.value.scope === agentScope.value &&
  openAgents.value.navigation === router.currentRoute.value
const agentList = (key: string) => {
  const scope = agentScope.value,
    navigation = router.currentRoute.value
  return {
    open: agentOpen(key),
    'onUpdate:open': (open: boolean) => {
      if (open) openAgents.value = { key, scope, navigation }
      else if (agentOpen(key)) closeAgents()
    },
  }
}
watch([() => shell.sidebarOpen, () => shell.fullscreen && shell.sidebarDrawer], ([open]) => {
  if (!open) closeAgents()
  scene.menus.display.value = scene.menus.canvas.value = scene.menus.create.value = false
  scene.menus.featureMenu.value = ''
})
watch(
  [scene.menus.display, scene.menus.canvas, scene.menus.create, scene.menus.featureMenu],
  (menus) => {
    if (!shell.fullscreen && menus.some(Boolean)) shell.sidebarOpen = false
  },
)

/** A quieted terminal reports nothing here, and so do the agents of a quieted canvas. */
const dnd = useDnd()
function agentsOf(canvas?: Canvas, topology = workspace.topology) {
  return canvasAgents(
    canvas,
    topology,
    view.order,
    (terminalId) => dnd.windowMuted(terminalId) || (!!canvas && dnd.canvasMuted(canvas.id)),
  )
}
/** The working set's own quiet hides its agents' statuses; the terminals' cards stay real. */
function workingSetAgents() {
  const entries = workspace.workingSetEntries
  return dnd.canvasMuted('working-set')
    ? entries.map((agent) => ({ ...agent, status: 'unknown' as const }))
    : entries
}
const runtimeConnections = computed(() =>
  workspace.connectionGroups.filter((group) => group.runtimes.length),
)
function runtimeTitle(connection: Connection, runtime: Runtime, listing?: RuntimeSnapshot) {
  const version = listing?.serverVersion
  return [
    runtime.name,
    connectionAddress(connection),
    version && `${runtimeKind(runtime.runtime)} ${version}`,
  ]
    .filter(Boolean)
    .join(' · ')
}
function showRuntime(id: string) {
  shell.connectionsOpen = false
  void scene.visit('overview', { fitNodeId: `runtime:${id}` })
}
async function newCanvas() {
  shell.sidebarOpen = false
  const created = await editCanvasName()
  if (created) void scene.visit(created)
}
</script>

<template>
  <DefineNavigation>
    <div class="sidebar-navigation">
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
            :active="shell.featurePage === 'assets'"
            :indicator="assetsIndicator"
            :detail="assets.unread.value ? t('assets.unread', assets.unread.value) : undefined"
            :fresh="workspace.freshStatuses"
            @select="openPage('assets')"
          />
          <CanvasNavItem
            v-if="view.features.includes('notes')"
            class="feature-nav-item"
            icon="i-lucide-sticky-note"
            :name="t('panels.note.library')"
            :active="shell.featurePage === 'notes'"
            @select="openPage('notes')"
          />
          <CanvasNavItem
            v-if="view.features.includes('automation')"
            class="feature-nav-item"
            icon="i-lucide-bot"
            :name="t('automation.title')"
            :active="shell.featurePage === 'automation'"
            :indicator="automation.indicator.value"
            :detail="prompts ? t('automation.waiting', prompts) : undefined"
            :fresh="workspace.freshStatuses"
            @select="openPage('automation')"
          />
          <CanvasNavItem
            v-if="view.features.includes('devices')"
            class="feature-nav-item"
            icon="i-lucide-monitor-smartphone"
            :name="t('devices.title')"
            :active="shell.featurePage === 'devices'"
            @select="openPage('devices')"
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
          size="xs"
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
      <nav v-if="runtimeConnections.length" class="runtime-nav" :aria-label="t('app.connections')">
        <SidebarList
          :key="activeInstanceId"
          :items="runtimeConnections"
          handle=".connection-subsection-label"
          @reorder="(ids) => workspace.rememberSidebarOrder('connections', ids)"
        >
          <template #default="{ item: group, hint }">
            <section class="connection-section" :aria-label="group.name">
              <div class="sidebar-divider" role="separator" />
              <h2
                class="connection-subsection-label"
                :title="group.name"
                :aria-label="`${group.name}. ${hint}`"
                aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
                tabindex="0"
              >
                <span class="truncate">{{ group.name }}</span>
              </h2>
              <CanvasNavItem
                v-for="{ runtime, listing } in group.runtimes"
                :key="runtime.id"
                class="runtime-nav-item"
                icon="i-lucide-server"
                :fresh="workspace.freshStatuses"
                :name="runtime.name"
                :title="runtimeTitle(group.connection, runtime, listing)"
                v-bind="{
                  ...runtimeIndicator(
                    listing,
                    t('terminal.connection.connecting'),
                    dnd.windowMuted,
                  ),
                  ...agentList(`runtime:${runtime.id}`),
                }"
                :agents="() => agentsOf(undefined, listing ? [listing] : [])"
                :actions-available="scene.reveal.available.value"
                :aria-description="hint"
                aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
                @go="(target) => scene.reveal.goTo('overview', target)"
                @select="showRuntime(runtime.id)"
              />
            </section>
          </template>
        </SidebarList>
      </nav>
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
        size="sm"
        :title="t('common.settings')"
        :aria-label="t('common.settings')"
        :disabled="!workspace.settings"
        @click="scene.dialogs.settings"
      />
    </div>
  </DefineNavigation>
  <USlideover
    v-if="shell.sidebarDrawer"
    v-model:open="shell.sidebarOpen"
    :content="{ onCloseAutoFocus }"
    side="left"
    :title="t('app.canvases')"
    :description="t('app.openCanvasList')"
    :ui="{
      overlay: 'top-[var(--window-controls-height)]',
      content:
        'top-[var(--window-controls-height)] w-[min(17.5rem,calc(var(--ui-viewport-width)*0.85))]',
    }"
  >
    <template #content>
      <aside id="canvas-sidebar" class="sidebar sidebar-open">
        <BrandMark :size="24">
          <div class="flex items-center justify-self-end gap-1">
            <slot />
            <UButton
              class="sidebar-close"
              icon="i-lucide-x"
              color="neutral"
              variant="ghost"
              size="xl"
              :aria-label="t('app.closeCanvasList')"
              @click="shell.sidebarOpen = false"
            />
          </div>
        </BrandMark>
        <ReuseNavigation />
      </aside>
    </template>
  </USlideover>
  <aside
    v-else
    id="canvas-sidebar"
    class="sidebar"
    :inert="workspaceInert"
    :aria-hidden="workspaceInert"
  >
    <!-- Keep the toolbar next in the tab order after the last card. -->
    <CanvasControls />
    <ReuseNavigation />
  </aside>
</template>
