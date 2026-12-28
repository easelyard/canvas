<script setup lang="ts">
import { computed, watch } from 'vue'
import { RouterView } from 'vue-router'
import { useDark } from '@vueuse/core'
import CanvasControls from '../components/canvas/CanvasControls.vue'
import CanvasHeader from '../components/canvas/CanvasHeader.vue'
import CanvasStage from '../components/canvas/CanvasStage.vue'
import PictureInPicture from '../components/canvas/PictureInPicture.vue'
import FocusOverlay from '../components/canvas/FocusOverlay.vue'
import { createCanvasScene } from '../composables/canvas/scene/scene'
import DownloadPreviewDialog from '../components/files/DownloadPreviewDialog.vue'
import { downloadPreview } from '../composables/files/downloads'
import { useAutomationEditToasts } from '../composables/automation/edit-toasts'
import { useAutomationPrompts } from '../composables/automation/prompts'
import { useDisplayCutout } from '../composables/display-cutout'
import NotificationCenter from '../components/notifications/NotificationCenter.vue'
import NotificationHost from '../components/notifications/NotificationHost.vue'
import { appliedContentFont, contentFontStyle } from '../composables/settings/content-font'
import CutoutPreview from '../components/settings/CutoutPreview.vue'
import SettingsDialog from '../components/settings/SettingsDialog.vue'
import { capturedApp } from '../composables/terminal/capture'
import DirectoryDialog from '../components/terminal/DirectoryDialog.vue'
import { useTerminalWindow } from '../composables/terminal/terminals'
import { setTerminalTheme } from '../composables/terminal/terminal-presentation'
import UrlDialog from '../components/terminal/UrlDialog.vue'
import ConnectionsPanel from '../components/connections/ConnectionsPanel.vue'
import WorkspaceSidebar from '../components/workspace/WorkspaceSidebar.vue'

// One signed-in workspace: the sidebar, and the canvas the address names.
const scene = createCanvasScene()
const { workspace, shell, focus, morph } = scene
const dark = useDark()
watch(
  [() => workspace.settings?.terminalTheme, dark],
  ([mode, dark]) => setTerminalTheme(mode ?? 'dark', dark ? 'dark' : 'light'),
  { immediate: true, flush: 'sync' },
)
useTerminalWindow(window)
useAutomationEditToasts()
useAutomationPrompts()
const { hasSafeTop } = useDisplayCutout()
const drawerHeader = computed(() => shell.fullscreen && shell.sidebarDrawer)
</script>

<template>
  <div
    class="app-shell"
    :class="[
      morph.state.value && `canvas-morph-${morph.state.value.phase}`,
      {
        'has-feature-page': shell.featurePage,
        'canvas-fullscreen': shell.fullscreen,
        'mobile-layout': shell.mobile,
        'sidebar-drawer': shell.sidebarDrawer,
        'has-display-cutout': hasSafeTop,
        'cutout-preview-active': shell.settingsOpen && shell.mobile && hasSafeTop,
      },
    ]"
    :style="[
      shell.viewportStyle,
      contentFontStyle,
      scene.background.mica.style.value,
      morph.state.value && { '--canvas-morph-shift': `${morph.state.value.shift}px` },
    ]"
    :data-content-font="appliedContentFont"
  >
    <NotificationCenter v-if="workspace.state" :key="workspace.state.instanceId" />
    <NotificationHost :portal="shell.overlayRoot" />
    <CanvasHeader v-if="!drawerHeader" />
    <main
      class="workspace"
      :inert="focus.workspaceInert.value"
      :aria-hidden="focus.workspaceInert.value"
    >
      <CanvasStage />
      <CanvasControls v-if="shell.sidebarDrawer" />
      <RouterView
        v-if="shell.featurePage && scene.view.features.includes(shell.featurePage)"
        class="workspace-page"
        v-bind="
          shell.featurePage === 'assets' ? { focus: scene.reveal.assetFocus.value } : undefined
        "
      />
    </main>
    <WorkspaceSidebar>
      <CanvasHeader v-if="drawerHeader" />
    </WorkspaceSidebar>
    <ConnectionsPanel />
    <FocusOverlay />
    <PictureInPicture v-if="scene.pip.current.value" :target="scene.pip.current.value.target" />
    <DirectoryDialog />
    <UrlDialog />
    <DownloadPreviewDialog
      v-if="downloadPreview"
      :key="downloadPreview.group ?? downloadPreview.id"
      :preview="downloadPreview"
    />
    <SettingsDialog
      v-if="shell.settingsOpen && workspace.settings"
      :settings="workspace.settings"
      :cutout="shell.mobile && hasSafeTop"
      @close="shell.settingsOpen = false"
    />
    <!-- One portal root for every overlay: a single layer above the shell, stacked by open order. -->
    <div :ref="shell.adoptOverlayRoot" class="overlay-root" />
    <!-- The same layer, later in the document: the cutout preview paints above dialogs. -->
    <div v-if="shell.settingsOpen && shell.mobile && hasSafeTop" class="overlay-root">
      <CutoutPreview
        :captured="!!focus.terminal.value && !!capturedApp(focus.terminal.value.id)?.visible"
      />
    </div>
  </div>
</template>

<style scoped>
.app-shell {
  --app-header-height: 3rem;
  display: grid;
  grid-template-columns: 10.5rem minmax(0, 1fr);
  grid-template-rows: var(--app-header-height) minmax(0, 1fr);
  grid-template-areas: 'header header' 'sidebar workspace';
}
.sidebar-drawer {
  grid-template-columns: minmax(0, 1fr);
  grid-template-areas: 'header' 'workspace';
}
.mobile-layout {
  --app-header-height: calc(2.75rem + var(--ui-safe-top));
}
.canvas-fullscreen {
  grid-template-areas: 'header workspace' 'sidebar workspace';
}
.canvas-fullscreen.sidebar-drawer {
  --app-header-height: var(--window-controls-height);
  grid-template: 'workspace' minmax(0, 1fr) / minmax(0, 1fr);
}
/* The header is the title bar of the installed app. */
@media (display-mode: window-controls-overlay) {
  .app-shell:not(.canvas-fullscreen) {
    --app-header-height: var(--window-controls-height);
  }
}
/* While Settings previews the camera's cutout, dialogs keep clear of the preview. */
.cutout-preview-active {
  --dialog-safe-top: max(2.75rem, var(--mobile-safe-top));
}
.workspace {
  grid-area: workspace;
  position: relative;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
}
.mobile-layout .workspace {
  overflow: hidden;
}
/* A Feature's page lies over the canvas, which stays mounted and keeps its place. */
.workspace-page {
  position: absolute;
  inset: 0;
  z-index: 8;
  background: var(--ui-bg);
}
</style>
