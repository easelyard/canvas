<script setup lang="ts">
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import UChip from '@nuxt/ui/components/Chip.vue'
import UDropdownMenu, { type DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue'
import { useOverviewMenu } from '../../composables/canvas/overview-menu'
import BrandMark from '../BrandMark.vue'
import SaveStatus from '../SaveStatus.vue'
import { apiRevision, segment, write } from '../../api/api'
import { menuUiFor } from '../../composables/canvas/card-surface'
import { usePointerDismiss } from '../../composables/pointer-dismiss'
import { contentFontReady } from '../../composables/settings/content-font'
import { confirmAction, editCanvasName, editConnection } from '../../composables/workspace/dialogs'
import { layoutOwner } from '../../stores/edits'
import { isTerminalNode } from '../../api/types'
import { useDnd } from '../../composables/workspace/dnd'
import type CanvasFileDrop from './CanvasFileDrop.vue'
import { visitDeviceView } from '../../composables/workspace/presence'
import { useTimeFormat } from '../../composables/time-format'
import DeviceViews from '../workspace/DeviceViews.vue'
import { useAutomationEdit } from '../../composables/workspace/automation'
import OverviewDisplayMenu from './OverviewDisplayMenu.vue'
import { retryTerminal } from '../../composables/terminal/terminals'
import { useCanvasScene } from '../../composables/canvas/scene/scene'

// The bar above a canvas: what it is, what it holds, and what can be done with it.
const props = defineProps<{ fileDrop?: InstanceType<typeof CanvasFileDrop> }>()
const { t } = useI18n()
const time = useTimeFormat()
const scene = useCanvasScene()
const { workspace, edits, shell, view, menus } = scene
/** A Feature's page covers the canvas; the bar names it and keeps only what still applies. */
const arranging = useAutomationEdit('canvas', () => scene.route.canvasId.value)
const assetsOn = computed(() => view.features.includes('assets'))
const page = computed(() =>
  shell.featurePage && view.features.includes(shell.featurePage.feature)
    ? shell.featurePage.feature
    : undefined,
)
const featureHeader = computed(() => (page.value ? scene.featureHeader.current.value : undefined))
const title = computed(
  () => featureHeader.value?.title ?? (page.value ? t(`${page.value}.title`) : scene.name.value),
)
const counts = computed(() => {
  if (page.value) {
    if (featureHeader.value?.hideCounts) return ''
    if (page.value === 'devices') return t('devices.count', workspace.devices.length)
    if (page.value === 'assets') return t('app.assetCount', workspace.state?.assets.count ?? 0)
    return t('automation.sessionCount', workspace.state?.automation.sessions.length ?? 0)
  }
  if (workspace.pending || workspace.undiscoveredRuntimes.length) return ''
  const windows = workspace.allWindows.length
  if (scene.kind.value === 'overview')
    return view.filtered
      ? t('app.filteredWindows', {
          visible: scene.graph.visibleOverviewCount.value,
          total: windows,
        })
      : t('app.overviewCount', {
          connections: t('app.connectionCount', workspace.connections.length),
          windows: t('app.windowCount', windows),
        })
  if (scene.kind.value === 'working-set')
    return t('app.windowCount', scene.paging.pages.value.length)
  const nodes = scene.canvas.value?.nodes || []
  const count = (type: string) => nodes.filter((node) => node.type === type).length
  return (
    [
      nodes.some(isTerminalNode) && t('app.windowCount', count('terminal')),
      count('note') && t('app.noteCount', count('note')),
      assetsOn.value && count('asset') && t('app.assetCount', count('asset')),
    ]
      .filter(Boolean)
      .join(' · ') || t('app.emptyCanvas')
  )
})

/** Leave the drawer before an action hands focus to the canvas. */
function canvasAction(action: () => void) {
  return () => {
    shell.sidebarOpen = false
    action()
  }
}
const createItems = computed<DropdownMenuItem[]>(() => [
  {
    label: t('app.addNote'),
    icon: 'i-lucide-sticky-note',
    onSelect: canvasAction(scene.windows.addNote),
  },
  ...(assetsOn.value
    ? [
        {
          label: t('app.uploadFile'),
          icon: 'i-lucide-upload',
          disabled: props.fileDrop?.uploading,
          onSelect: canvasAction(() => props.fileDrop?.chooseFiles()),
        },
      ]
    : []),
])
const overviewItems = useOverviewMenu()
watch(menus.canvas, () => {
  scene.presence.preview.value = undefined
})
const menuTrigger = useTemplateRef<{ $el: HTMLElement }>('menuTrigger')
const menuDismiss = usePointerDismiss(menus.canvas, () => menuTrigger.value?.$el, {
  // Submenus are portalled. Only canvas gestures need dismissal during capture.
  outside: (event) =>
    event.target instanceof Element && !!event.target.closest('.graph-wrap, .focus-overlay'),
})
/** A view switch that stays in the menu when toggled. */
const toggle = (label: string, icon: string, model: 'minimap' | 'navigation') => ({
  type: 'checkbox' as const,
  label,
  icon,
  checked: view[model],
  onSelect: (event: Event) => event.preventDefault(),
  onUpdateChecked: (checked: boolean) => {
    view[model] = checked
  },
})
function editBackground() {
  const kind = scene.kind.value
  shell.backgroundCanvas =
    kind === 'custom'
      ? (scene.canvas.value ?? null)
      : {
          id: kind,
          name: workspace.canvasName(kind),
          nodes: [],
          background: workspace.systemBackgrounds[kind],
        }
}
async function deleteCanvas() {
  const canvas = scene.canvas.value
  if (!canvas || !(await scene.layout.leave())) return
  void confirmAction({
    title: t('app.deleteNamed', { name: canvas.name }),
    description: t('app.deleteCanvasDescription'),
    danger: true,
    button: t('app.deleteCanvas'),
    submit: async () => {
      if (!(await edits.flushNotes(canvas.id))) return
      await write(`/api/canvases/${segment(canvas.id)}`, 'DELETE')
      edits.discard(canvas.id)
      await workspace.sync()
    },
  })
}
const connectionsItem = () => ({
  label: t('app.connections'),
  icon: 'i-lucide-server',
  onSelect: () => {
    shell.connectionsOpen = true
  },
})
const dnd = useDnd()
/** The canvas being shown, system canvases included: each keeps its own quiet. */
const dndItem = computed<DropdownMenuItem>(() => ({
  type: 'checkbox' as const,
  label: t('app.doNotDisturb'),
  icon: 'i-lucide-bell-off',
  checked: dnd.canvasMuted(scene.route.canvasId.value),
  onSelect: (event: Event) => event.preventDefault(),
  onUpdateChecked: (checked: boolean) => dnd.setCanvas(scene.route.canvasId.value, checked),
}))
/** The picker adds to the canvas being shown; it no longer asks which canvas that is. */
function openAddWindows() {
  const canvas = scene.canvas.value
  if (canvas) void scene.dialogs.addWindows({ canvas })
}
async function refreshCanvas() {
  const canvas = scene.route.canvasId.value,
    revision = apiRevision.value
  await workspace.refresh()
  if (canvas !== scene.route.canvasId.value || revision !== apiRevision.value) return
  for (const node of scene.graph.nodes.value)
    if (node.type === 'terminal' && node.data.available) retryTerminal(node.data)
}
type DeviceMenuItem =
  DropdownMenuItem | { slot: 'device'; label: string; preview: typeof scene.presence.preview.value }
const menuItems = computed<DeviceMenuItem[][]>(() => {
  if (page.value) {
    const groups = [...(featureHeader.value?.more ?? [])]
    if (shell.mobile) groups.push([connectionsItem()])
    return groups
  }
  const groups: DeviceMenuItem[][] = []
  const actions: DeviceMenuItem[] = []
  const refresh = {
    label: t('app.refresh'),
    icon: 'i-lucide-refresh-cw',
    disabled: workspace.refreshing,
    onSelect: () => void refreshCanvas(),
  }
  if (shell.fullscreen) {
    groups.push([connectionsItem(), refresh])
    actions.push({ type: 'label', label: scene.name.value, ui: { itemLabel: 'max-w-48 truncate' } })
    if (scene.kind.value === 'overview')
      actions.push({
        label: t('app.filterSort'),
        icon: 'i-lucide-list-filter',
        children: overviewItems.value,
      })
  } else {
    actions.push(refresh)
    if (shell.mobile) actions.push(connectionsItem())
  }

  if ((shell.fullscreen || shell.mobile) && scene.custom.value) {
    actions.push({
      label: t('app.addWindows'),
      icon: 'i-lucide-layers',
      onSelect: canvasAction(openAddWindows),
    })
    if (shell.fullscreen) actions.push(...createItems.value)
    if (shell.mobile && !scene.layout.editing.value)
      actions.push({
        label: t('app.layoutEdit'),
        disabled: arranging.value?.active,
        icon: 'i-lucide-move',
        onSelect: canvasAction(scene.layout.start),
      })
  }
  const here = scene.route.canvasId.value
  const devices = scene.presence.peers.value.flatMap(
    ({ name, avatar, color, views, positions }) => {
      const live = views.find((v) => v.canvas === here)
      const view = live ?? positions.find((v) => v.canvas === here)
      return view
        ? [
            {
              label: name,
              avatar: { src: avatar, alt: name },
              description: [view.resourceName, !live && time.when(view.activeAt)]
                .filter(Boolean)
                .join(' · '),
              slot: 'device' as const,
              preview: { view, color },
              onSelect: () => visitDeviceView(scene, view),
            },
          ]
        : []
    },
  )
  if (devices.length)
    actions.push({
      label: t('settings.devices'),
      icon: 'i-lucide-monitor-smartphone',
      children: devices,
    })
  actions.push({ label: t('app.background'), icon: 'i-lucide-image', onSelect: editBackground })
  groups.push(actions, [
    dndItem.value,
    toggle(t('app.minimap'), 'i-lucide-map', 'minimap'),
    toggle(t('app.navigation'), 'i-lucide-panel-bottom', 'navigation'),
  ])
  if (scene.custom.value)
    groups.push([
      {
        label: t('app.renameCanvas'),
        icon: 'i-lucide-pencil',
        onSelect: () => void editCanvasName(scene.canvas.value),
      },
      {
        label: t('app.deleteCanvas'),
        icon: 'i-lucide-trash',
        color: 'error',
        onSelect: () => void deleteCanvas(),
      },
    ])
  return groups
})
watch(
  () => shell.backgroundCanvas,
  (editing, was) => {
    if (was && !editing) void nextTick(() => menuTrigger.value?.$el.focus())
  },
)
watch(
  () => featureHeader.value?.primary?.disabled,
  (disabled) => {
    if (disabled) menus.create.value = false
  },
)
const featureMenuUis = computed(() =>
  Object.fromEntries(
    (featureHeader.value?.menus ?? []).map((menu) => [menu.key, menuUiFor(undefined, menu.items)]),
  ),
)
function setFeatureMenu(key: string, open: boolean) {
  if (open) menus.featureMenu.value = key
  else if (menus.featureMenu.value === key) menus.featureMenu.value = ''
}
const hidden = computed(() => (contentFontReady.value && shell.cardMaximized) || undefined)
const labelled = { label: '@max-[620px]/header:hidden' }
const menuUi = ref({
  content: 'canvas-menu min-w-[200px] w-max max-w-[calc(var(--ui-viewport-width)-16px)]',
  group: 'space-y-0.5',
  itemLabel: 'whitespace-nowrap',
})
</script>

<template>
  <header
    class="workspace-header"
    :class="{ '@container/header': !shell.fullscreen }"
    :inert="hidden"
    :aria-hidden="hidden"
  >
    <BrandMark v-if="!shell.sidebarDrawer" class="header-brand" :size="21" />
    <div v-if="!shell.fullscreen" class="flex min-w-0 flex-1 items-center gap-2">
      <UButton
        v-if="shell.sidebarDrawer"
        class="mobile-menu-trigger"
        icon="i-lucide-menu"
        color="neutral"
        variant="ghost"
        size="sm"
        :aria-label="t('app.openCanvasList')"
        aria-controls="canvas-sidebar"
        :aria-expanded="shell.sidebarOpen"
        @click="shell.sidebarOpen = !shell.sidebarOpen"
      />
      <UButton
        v-if="featureHeader?.back"
        class="header-back"
        icon="i-lucide-arrow-left"
        color="neutral"
        variant="ghost"
        size="sm"
        :title="featureHeader.back.label"
        :aria-label="featureHeader.back.label"
        @click="featureHeader.back.onClick()"
      />
      <h1 v-if="workspace.state" class="truncate text-sm font-medium" :title="title">
        {{ title }}
      </h1>
      <span v-if="counts && !shell.mobile" class="header-counts truncate text-xs text-dimmed">
        {{ counts }}
      </span>
      <!-- The canvas's own save state follows its name; its fixed slot never reflows the row. -->
      <SaveStatus
        v-if="scene.custom.value && !shell.mobile && !page"
        :owner="layoutOwner(scene.route.canvasId.value)"
        size="xs"
      />
      <DeviceViews />
    </div>
    <div
      class="header-actions flex shrink-0 items-center gap-1"
      :inert="workspace.pending || scene.layout.editing.value || undefined"
    >
      <OverviewDisplayMenu
        v-if="!shell.fullscreen && scene.kind.value === 'overview' && !page"
        :items="overviewItems"
      />
      <template v-if="page && featureHeader">
        <UDropdownMenu
          v-for="menu in featureHeader.menus ?? []"
          :key="menu.key"
          :open="menus.featureMenu.value === menu.key"
          :modal="false"
          :items="menu.items"
          :content="{ align: 'end' }"
          :ui="featureMenuUis[menu.key]"
          @update:open="(open: boolean) => setFeatureMenu(menu.key, open)"
        >
          <UButton
            class="relative"
            :active="menus.featureMenu.value === menu.key"
            :icon="menu.icon"
            color="neutral"
            :variant="menu.active ? 'soft' : 'ghost'"
            size="sm"
            :title="menu.label"
            :aria-label="menu.label"
          >
            <template v-if="menu.active" #trailing>
              <UChip standalone inset size="sm" class="absolute right-1 top-1" />
            </template>
          </UButton>
        </UDropdownMenu>
        <template v-if="shell.mobile && featureHeader.primary">
          <UDropdownMenu
            v-if="featureHeader.primary.kind === 'menu'"
            v-model:open="menus.create.value"
            :modal="false"
            :disabled="featureHeader.primary.disabled"
            :items="featureHeader.primary.items"
            :content="{ align: 'end' }"
          >
            <UButton
              :active="menus.create.value"
              :icon="featureHeader.primary.icon"
              color="neutral"
              variant="ghost"
              size="sm"
              :disabled="featureHeader.primary.disabled"
              :title="featureHeader.primary.label"
              :aria-label="featureHeader.primary.label"
            />
          </UDropdownMenu>
          <UButton
            v-else
            :icon="featureHeader.primary.icon"
            color="neutral"
            variant="ghost"
            size="sm"
            :disabled="featureHeader.primary.disabled"
            :title="featureHeader.primary.label"
            :aria-label="featureHeader.primary.label"
            @click="featureHeader.primary.onClick()"
          />
        </template>
      </template>
      <template v-if="!shell.fullscreen && scene.custom.value && !page">
        <UDropdownMenu
          v-model:open="menus.create.value"
          :items="createItems"
          :content="{ align: 'end' }"
        >
          <UButton
            class="canvas-create-trigger"
            :active="menus.create.value"
            icon="i-lucide-plus"
            color="neutral"
            variant="ghost"
            size="sm"
            :title="t('app.addContent')"
            :aria-label="t('app.addContent')"
          />
        </UDropdownMenu>
      </template>
      <UDropdownMenu
        v-if="menuItems.length"
        v-model:open="menus.canvas.value"
        :modal="false"
        :items="menuItems"
        :content="
          shell.fullscreen && !shell.sidebarDrawer
            ? { side: 'right', align: 'start', sideOffset: 13, ...menuDismiss }
            : { align: 'end', ...menuDismiss }
        "
        :ui="menuUi"
      >
        <template #device-label="{ item }">
          <span
            class="block"
            @pointerenter="scene.presence.preview.value = item.preview"
            @pointerleave="scene.presence.preview.value = undefined"
          >
            {{ item.label }}
          </span>
        </template>
        <UButton
          ref="menuTrigger"
          class="canvas-menu-trigger"
          :active="menus.canvas.value"
          icon="i-lucide-ellipsis"
          color="neutral"
          variant="ghost"
          size="sm"
          :title="page ? t('common.more') : t('app.canvasSettings')"
          :aria-label="page ? t('common.more') : t('app.canvasSettings')"
        />
      </UDropdownMenu>
      <!-- Labelled actions form their own group, set apart from the icon actions. -->
      <div
        v-if="!shell.mobile && !shell.fullscreen"
        class="header-labelled-actions ms-1 flex items-center gap-2"
      >
        <UButton
          icon="i-lucide-server"
          color="neutral"
          variant="subtle"
          size="sm"
          :active="shell.connectionsOpen"
          :aria-pressed="shell.connectionsOpen"
          :label="t('app.connections')"
          :title="t('app.connections')"
          :ui="labelled"
          @click="shell.connectionsOpen = true"
        />
        <template v-if="page && featureHeader?.primary">
          <UDropdownMenu
            v-if="featureHeader.primary.kind === 'menu'"
            v-model:open="menus.create.value"
            :modal="false"
            :disabled="featureHeader.primary.disabled"
            :items="featureHeader.primary.items"
            :content="{ align: 'end' }"
          >
            <UButton
              :active="menus.create.value"
              active-color="primary"
              active-variant="soft"
              :icon="featureHeader.primary.icon"
              size="sm"
              :disabled="featureHeader.primary.disabled"
              :label="featureHeader.primary.label"
              :title="featureHeader.primary.label"
              :aria-label="featureHeader.primary.label"
              :ui="labelled"
            />
          </UDropdownMenu>
          <UButton
            v-else
            :icon="featureHeader.primary.icon"
            size="sm"
            :disabled="featureHeader.primary.disabled"
            :label="featureHeader.primary.label"
            :title="featureHeader.primary.label"
            :aria-label="featureHeader.primary.label"
            :ui="labelled"
            @click="featureHeader.primary.onClick()"
          />
        </template>
        <UButton
          v-else-if="scene.kind.value === 'overview' && !page"
          icon="i-lucide-plus"
          size="sm"
          :label="t('app.addConnection')"
          :title="t('app.addConnection')"
          :ui="labelled"
          @click="editConnection()"
        />
        <UButton
          v-else-if="scene.custom.value && !page"
          icon="i-lucide-layers"
          size="sm"
          :label="t('app.addWindows')"
          :title="t('app.addWindows')"
          :ui="labelled"
          @click="openAddWindows"
        />
      </div>
    </div>
  </header>
</template>
