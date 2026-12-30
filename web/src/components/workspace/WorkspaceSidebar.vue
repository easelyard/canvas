<script setup lang="ts">
import { computed } from 'vue'
import { createReusableTemplate } from '@vueuse/core'
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import USlideover from '@nuxt/ui/components/Slideover.vue'
import CanvasControls from '../canvas/CanvasControls.vue'
import BrandMark from '../BrandMark.vue'
import { useCanvasScene } from '../../composables/canvas/scene/scene'
import AccountMenu from '../instances/AccountMenu.vue'
import { activeInstanceId } from '../../composables/instances/instances'
import type { Canvas, Connection, Runtime, RuntimeSnapshot } from '../../api/types'
import { useDoNotDisturb } from '../../composables/workspace/do-not-disturb'
import { canvasAgents } from '../../utils/workspace/canvas-agents'
import { runtimeIndicator } from '../../utils/workspace/canvas-status'
import { connectionAddress, runtimeKind } from '../../utils/connections/connection-display'
import { useAssets } from '../../composables/files/assets'
import { useAutomation } from '../../composables/automation/automation'
import type { FeaturePage } from '../../stores/shell'
import CanvasNavItem from './CanvasNavItem.vue'
import { editCanvasName } from '../../composables/workspace/dialogs'
import SidebarList from './SidebarList.vue'

// Where to go: the working set, every canvas, and the connections behind them.
const { t } = useI18n()
const [DefineNavigation, ReuseNavigation] = createReusableTemplate()
const scene = useCanvasScene()
const { workspace, shell, view } = scene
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
const assets = useAssets()
const automation = useAutomation()
const pages = computed(() => {
  const unread = assets.unread.value,
    prompts = automation.summary.value?.prompts.length
  return [
    {
      feature: 'assets' as const,
      icon: 'i-lucide-package',
      name: t('assets.title'),
      // Unread Assets have the breathing dot of a finished agent.
      indicator: unread ? { count: unread, status: 'done' as const } : undefined,
      detail: unread ? t('assets.unread', unread) : undefined,
    },
    { feature: 'notes' as const, icon: 'i-lucide-sticky-note', name: t('panels.note.library') },
    {
      feature: 'automation' as const,
      icon: 'i-lucide-bot',
      name: t('automation.title'),
      indicator: automation.indicator.value,
      detail: prompts ? t('automation.waiting', prompts) : undefined,
    },
    {
      feature: 'devices' as const,
      icon: 'i-lucide-monitor-smartphone',
      name: t('devices.title'),
    },
  ].filter(({ feature }) => view.features.includes(feature))
})
const { workspaceInert } = scene.focus

/** A quieted terminal reports nothing here, and so do the agents of a quieted canvas. */
const doNotDisturb = useDoNotDisturb()
function agentsOf(canvas?: Canvas, topology = workspace.topology) {
  return canvasAgents(
    canvas,
    topology,
    view.order,
    (terminalId) =>
      workspace.muted(terminalId) || (!!canvas && doNotDisturb.canvasMuted(canvas.id)),
  )
}
/** The working set's own quiet hides its agents' statuses; the terminals' cards stay real. */
function workingSetAgents() {
  const entries = workspace.workingSetEntries
  return doNotDisturb.canvasMuted('working-set')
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
            :agents="workingSetAgents"
            :actions-available="scene.reveal.available.value"
            @go="(target) => scene.reveal.goTo('working-set', target)"
            @select="scene.visit('working-set')"
          />
          <CanvasNavItem
            v-for="{ feature, ...row } in pages"
            :key="feature"
            class="feature-nav-item"
            v-bind="row"
            :fresh="workspace.freshStatuses"
            :active="shell.featurePage === feature"
            @select="openPage(feature)"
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
                v-bind="
                  runtimeIndicator(listing, t('terminal.connection.connecting'), workspace.muted)
                "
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
      <AccountMenu />
      <UButton
        class="sidebar-settings"
        icon="i-lucide-settings"
        color="neutral"
        variant="ghost"
        size="sm"
        :title="t('common.settings')"
        :aria-label="t('common.settings')"
        :disabled="!workspace.settings"
        @click="scene.openSettings"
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
        <BrandMark class="sidebar-brand" :size="20">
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

<style scoped>
.sidebar {
  --sidebar-rail: 1.75rem;
  --sidebar-row: 2rem;
  --sidebar-icon: 1rem;
  --sidebar-gap: 0.25rem;
  grid-area: sidebar;
  z-index: 3;
  display: flex;
  flex-direction: column;
  min-height: 0;
  border-right: 1px solid var(--scene-line);
  background-color: var(--surface);
  user-select: none;
}
/* As a drawer the sidebar fills its slideover, with touch-sized rows. */
.sidebar-open {
  --sidebar-rail: 2.5rem;
  --sidebar-row: 2.75rem;
  height: 100%;
  border-right: 0;
  padding: var(--ui-safe-top) max(0.5rem, var(--ui-safe-right)) var(--ui-safe-bottom)
    max(0.5rem, var(--ui-safe-left));
}
/* Fixed rows reserve the same native gutter as the navigation scrollport. */
.sidebar-brand,
.sidebar-navigation,
.sidebar-footer {
  overflow: hidden;
  scrollbar-gutter: stable both-edges;
}
@supports not selector(::-webkit-scrollbar) {
  .sidebar-brand,
  .sidebar-navigation,
  .sidebar-footer {
    scrollbar-width: thin;
  }
}
.sidebar-brand {
  flex: none;
  display: grid;
  grid-template-columns: var(--sidebar-rail) minmax(0, 1fr) auto;
  column-gap: var(--sidebar-gap);
  height: 3.25rem;
  font-size: var(--text-xl);
  container-type: inline-size;
}
/* Its actions' icons are as large as the mark. */
.sidebar-brand :deep(svg:not(.brand-wordmark)) {
  width: 1.25rem;
  height: 1.25rem;
}
/* Keep the mark and both actions when the wordmark no longer fits. */
@container (width < 11.875rem) {
  .canvas-fullscreen .sidebar-brand :deep(.brand-name) {
    visibility: hidden;
  }
}
.sidebar-navigation {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding-bottom: 0.5rem;
}
@property --sidebar-thumb {
  syntax: '<color>';
  inherits: true;
  initial-value: transparent;
}
.sidebar:not(.sidebar-open) > .sidebar-navigation {
  order: -1;
  padding-inline: 0.25rem;
  @media (hover: hover) and (forced-colors: none) {
    @media (prefers-reduced-motion: no-preference) {
      transition: --sidebar-thumb var(--thumb-fade, calc(var(--duration) * 5)) linear;
    }
    &:is(:hover, :focus-visible, :has(:focus-visible)) {
      --sidebar-thumb: color-mix(in srgb, var(--ui-text-muted) 62%, transparent);
      --thumb-fade: var(--duration);
    }
    &::-webkit-scrollbar-thumb {
      border-right: 1px solid transparent;
      background: var(--sidebar-thumb) padding-box;
    }
    &::-webkit-scrollbar-thumb:hover {
      background-color: color-mix(in srgb, var(--ui-text-muted) 67%, transparent);
    }
    &::-webkit-scrollbar-thumb:active {
      background-color: color-mix(in srgb, var(--ui-text-muted) 72%, transparent);
    }
    @supports not selector(::-webkit-scrollbar) {
      scrollbar-color: var(--sidebar-thumb) transparent;
    }
  }
}
/* Section headers and every row share one height, so a label sits midway
   between its divider (or the top) and its first row. */
.nav-section-label,
.connection-subsection-label {
  align-items: center;
  height: var(--sidebar-row);
  font-size: var(--text-xs);
  font-weight: 500;
  color: var(--ui-text-dimmed);
}
.nav-section-label {
  display: grid;
  grid-template-columns: minmax(0, 1fr) var(--sidebar-rail);
  column-gap: var(--sidebar-gap);
}
.nav-section-label > button {
  justify-self: center;
}
.connection-subsection-label {
  display: flex;
  cursor: grab;
}
.connection-subsection-label:focus-visible {
  outline: 2px solid var(--ui-primary);
  outline-offset: -2px;
}
/* A label starts where the icons below it do, centred by cap height (as in CanvasNavItem). */
.nav-section-label > span,
.connection-subsection-label > span {
  padding-block: 0.3em;
  padding-inline-start: calc((var(--sidebar-rail) - var(--sidebar-icon)) / 2);
  text-box: trim-both cap alphabetic;
}
.sidebar-divider {
  height: 1px;
  background: var(--scene-line);
}
.sidebar-footer {
  flex: none;
  display: grid;
  grid-template-columns: minmax(0, 1fr) var(--sidebar-rail);
  align-items: center;
  gap: var(--sidebar-gap);
  min-height: 3.5rem;
  padding: 0.5rem 0.25rem;
  border-top: 1px solid var(--scene-line);
}
.sidebar-open .sidebar-footer {
  min-height: 3.75rem;
  padding: 0.25rem 0;
}
/* The settings button sits on the same rail as the section buttons and status dots. */
.sidebar-settings {
  justify-self: center;
}
.sidebar-open .sidebar-settings {
  justify-content: center;
  min-width: 2.5rem;
  min-height: 2.5rem;
}
</style>
