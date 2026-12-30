<script setup lang="ts">
import { computed, defineAsyncComponent, onBeforeUnmount, ref, watchEffect } from 'vue'
import { useTitle } from '@vueuse/core'
import { RouterView, useRoute } from 'vue-router'
import UApp from '@nuxt/ui/components/App.vue'
import UTheme from '@nuxt/ui/components/Theme.vue'
import { apiRevision } from './api/api'
import { useScreenWakeLock } from './composables/screen-wake-lock'
import {
  notificationAtTop,
  notificationPortal,
} from './composables/notifications/notification-surface'
import TrustedPreviewDialog from './components/files/TrustedPreviewDialog.vue'
import InstanceLinkDialog from './components/instances/InstanceLinkDialog.vue'
import SignInView from './pages/SignInPage.vue'
import { useSessionStore } from './stores/session'
import { useShellStore } from './stores/shell'
import { useWorkspaceStore } from './stores/workspace'
import { developerMode } from './composables/developer-mode'
import { appResources } from './composables/app-resources'
import { uiLocale } from './plugins/i18n'
import NoticeHost from './components/NoticeHost.vue'
import PwaUpdatePrompt from './components/PwaUpdatePrompt.vue'

const ViewportDiagnostics = defineAsyncComponent(
  () => import('./components/settings/ViewportDiagnostics.vue'),
)
const route = useRoute()
const session = useSessionStore(),
  shell = useShellStore(),
  workspace = useWorkspaceStore()

useScreenWakeLock(computed(() => session.authenticated))
/** Signed in to the instance the address names, and that address is a canvas. */
const working = computed(
  () =>
    session.authenticated && !session.unknownInstance && !session.mismatch && !!route.params.canvas,
)

/**
 * Hold the pre-paint background until startup resolves to its first honest screen:
 * - Confirmed cold downloads or errors reveal SignInView (with live Splash) at 0ms.
 * - Confirmed warm reloads skip straight to RouterView (signed in) or SignInView form (signed out)
 *   without flashing a 0/4 splash or an intermediate sign-in spinner.
 * - A slow `/api/session` check still reveals SignInView after 200ms so instances can be switched.
 */
const bootSettled = ref(false)
let sessionHoldTimer: ReturnType<typeof setTimeout> | undefined
watchEffect(() => {
  if (bootSettled.value) return
  if (
    appResources.error.value ||
    appResources.downloading.value ||
    (appResources.ready.value && (working.value || !session.checking))
  ) {
    clearTimeout(sessionHoldTimer)
    bootSettled.value = true
    return
  }
  if (appResources.ready.value && session.checking && sessionHoldTimer === undefined) {
    sessionHoldTimer = setTimeout(() => {
      bootSettled.value = true
    }, 200)
  }
})
onBeforeUnmount(() => clearTimeout(sessionHoldTimer))

useTitle(() =>
  working.value && workspace.state
    ? `${workspace.canvasName(String(route.params.canvas))} - Canvas`
    : 'Canvas',
)
const touchTheme = {
  dropdownMenu: { item: 'min-h-11 items-center' },
  contextMenu: { item: 'min-h-11 items-center' },
}
</script>

<template>
  <UTheme :ui="shell.mobile ? touchTheme : undefined">
    <UApp
      :locale="uiLocale"
      :portal="shell.overlayRoot || false"
      :toaster="{
        portal: notificationPortal || false,
        position: notificationAtTop ? 'top-right' : 'bottom-right',
        // NoticeHost limits the toasts shown.
        max: Infinity,
        // One stack that opens on hover, which also pauses every toast's countdown.
        expand: false,
        ui: {
          viewport: notificationAtTop
            ? 'canvas-notifications top-0'
            : 'canvas-notifications bottom-0',
        },
      }"
    >
      <NoticeHost />
      <PwaUpdatePrompt />
      <!-- A new session or instance starts the workspace afresh, with nothing carried over. -->
      <RouterView v-if="working && appResources.ready.value" :key="apiRevision" />
      <div v-else-if="!bootSettled" class="h-full bg-muted" />
      <SignInView v-else />
      <TrustedPreviewDialog />
      <InstanceLinkDialog />
      <ViewportDiagnostics
        v-if="developerMode && working"
        :settings="workspace.settings ?? null"
        :reload-blocked="shell.modalOpen"
      />
    </UApp>
  </UTheme>
</template>
