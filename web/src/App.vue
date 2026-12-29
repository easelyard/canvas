<script setup lang="ts">
import { computed, defineAsyncComponent, onBeforeUnmount, ref } from 'vue'
import { useTitle } from '@vueuse/core'
import { RouterView, useRoute } from 'vue-router'
import { useI18n } from 'vue-i18n'
import UApp from '@nuxt/ui/components/App.vue'
import UIcon from '@nuxt/ui/components/Icon.vue'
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
const { t } = useI18n()
const route = useRoute()
const session = useSessionStore(),
  shell = useShellStore(),
  workspace = useWorkspaceStore()
appResources.start()
// Hold splash reveal briefly so warm-cache visits skip straight to the workspace without flicker.
const splashDelayed = ref(false)
const splashTimer = setTimeout(() => {
  splashDelayed.value = true
}, 200)
onBeforeUnmount(() => clearTimeout(splashTimer))
const splashVisible = computed(() => splashDelayed.value || !!appResources.error.value)
useScreenWakeLock(computed(() => session.authenticated))
/** Signed in to the instance the address names, and that address is a canvas. */
const working = computed(
  () =>
    session.authenticated && !session.unknownInstance && !session.mismatch && !!route.params.canvas,
)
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
      <div v-if="!session.ready" class="flex h-full items-center justify-center gap-3 text-muted">
        <UIcon name="i-lucide-loader-circle" class="size-4 animate-spin" />
        {{ t('common.loading') }}
      </div>
      <!-- A new session or instance starts the workspace afresh, with nothing carried over. -->
      <RouterView v-else-if="working && appResources.ready.value" :key="apiRevision" />
      <div
        v-else-if="!appResources.ready.value && (working || session.checking) && !splashVisible"
        class="h-full bg-muted"
      />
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
