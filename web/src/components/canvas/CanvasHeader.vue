<script setup lang="ts">
import { computed, useTemplateRef } from 'vue'
import { useI18n } from 'vue-i18n'
import UButton from '@nuxt/ui/components/Button.vue'
import UDropdownMenu from '@nuxt/ui/components/DropdownMenu.vue'
import BrandMark from '../BrandMark.vue'
import SaveStatus from '../SaveStatus.vue'
import DeviceAvatar from '../devices/DeviceAvatar.vue'
import DeviceViews from '../devices/DeviceViews.vue'
import FeatureHeaderMenu from '../feature/FeatureHeaderMenu.vue'
import { useCanvasMenu } from '../../composables/canvas/canvas-menu'
import { useCanvasSummary } from '../../composables/canvas/canvas-summary'
import { useCanvasScene } from '../../composables/canvas/scene/scene'
import { editConnection } from '../../composables/connections/dialogs'
import type { HeaderPrimaryAction as PrimaryAction } from '../../composables/feature/feature-header'
import { onlyOnCanvas, usePointerDismiss } from '../../composables/pointer-dismiss'
import { layoutOwner } from '../../stores/edits'
import HeaderPrimaryAction from './HeaderPrimaryAction.vue'
import OverviewDisplayMenu from './OverviewDisplayMenu.vue'

// The bar above a canvas: what it is, what it holds, and what can be done with it. A Feature's
// page covers the canvas; the bar then names the page and keeps only what still applies.
const { t } = useI18n()
const scene = useCanvasScene()
const { workspace, shell } = scene
const page = computed(() => shell.featurePage)
const featureHeader = computed(() => (page.value ? scene.featureHeader.current.value : undefined))
const summary = useCanvasSummary(scene)
const title = computed(() => (page.value ? featureHeader.value?.title : scene.name.value))
const count = computed(() => (page.value ? featureHeader.value?.count : summary.value))
const primary = computed<PrimaryAction | undefined>(() => {
  if (page.value) return featureHeader.value?.primary
  if (scene.kind.value === 'overview')
    return {
      kind: 'button',
      icon: 'i-lucide-plus',
      label: t('app.addConnection'),
      onClick: () => void editConnection(),
    }
  if (scene.custom.value)
    return {
      kind: 'button',
      icon: 'i-lucide-layers',
      label: t('app.addWindows'),
      onClick: scene.windows.choose,
    }
  return undefined
})

const menuTrigger = useTemplateRef('menuTrigger')
const { items, createItems } = useCanvasMenu(scene, menuTrigger)
const createOpen = shell.menuModel('create')
const menuOpen = shell.menuModel('canvas')
const menuDismiss = usePointerDismiss(menuOpen, menuTrigger, onlyOnCanvas)
const menuLabel = computed(() => t(page.value ? 'common.more' : 'app.canvasSettings'))
const { workspaceInert } = scene.focus
</script>

<template>
  <header
    class="workspace-header"
    :class="{ '@container/header': !shell.fullscreen }"
    :inert="workspaceInert"
    :aria-hidden="workspaceInert"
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
      <div
        class="canvas-heading flex min-w-0 items-center gap-2"
        :inert="scene.morph.state.value?.phase === 'leave'"
      >
        <h1 v-if="workspace.state" class="truncate text-sm font-medium" :title="title">
          {{ title }}
        </h1>
        <span v-if="count && !shell.mobile" class="header-counts truncate text-xs text-dimmed">
          {{ count }}
        </span>
        <!-- The canvas's own save state follows its name; its fixed slot never reflows the row. -->
        <SaveStatus
          v-if="scene.custom.value && !shell.mobile && !page"
          :owner="layoutOwner(scene.route.canvasId.value)"
          size="xs"
        />
        <DeviceViews v-if="!page" />
      </div>
    </div>
    <div
      class="header-actions flex shrink-0 items-center gap-1"
      :inert="workspace.pending || scene.layout.editing.value || undefined"
    >
      <template v-if="page">
        <FeatureHeaderMenu
          v-for="menu in featureHeader?.menus ?? []"
          :key="menu.key"
          :menu="menu"
        />
        <HeaderPrimaryAction v-if="shell.mobile && primary" :action="primary" compact />
      </template>
      <template v-else-if="!shell.fullscreen">
        <OverviewDisplayMenu v-if="scene.kind.value === 'overview'" />
        <UDropdownMenu
          v-if="scene.custom.value"
          v-model:open="createOpen"
          :items="createItems"
          :content="{ align: 'end' }"
        >
          <UButton
            class="canvas-create-trigger"
            :active="createOpen"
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
        v-if="items.length"
        v-model:open="menuOpen"
        :modal="false"
        :items="items"
        :content="{
          ...(shell.fullscreen && !shell.sidebarDrawer
            ? { side: 'right', align: 'start', sideOffset: 13 }
            : { align: 'end' }),
          ...menuDismiss,
        }"
        :ui="{
          content: 'canvas-menu min-w-50 w-max max-w-[calc(var(--ui-viewport-width)-1rem)]',
          group: 'space-y-0.5',
          itemLabel: 'whitespace-nowrap',
        }"
      >
        <template #peer-leading="{ item }">
          <DeviceAvatar :avatar="item.avatar" :away="item.away" />
        </template>
        <UButton
          ref="menuTrigger"
          class="canvas-menu-trigger"
          :active="menuOpen"
          icon="i-lucide-ellipsis"
          color="neutral"
          variant="ghost"
          size="sm"
          :title="menuLabel"
          :aria-label="menuLabel"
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
          :ui="{ label: '@max-[38.75rem]/header:hidden' }"
          @click="shell.connectionsOpen = true"
        />
        <HeaderPrimaryAction v-if="primary" :action="primary" />
      </div>
    </div>
  </header>
</template>
