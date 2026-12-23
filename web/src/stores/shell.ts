import { computed, ref, shallowRef, watch } from 'vue'
import { defineStore } from 'pinia'
import { useRoute } from 'vue-router'
import { useMediaQuery } from '@vueuse/core'
import { useOverlay } from '@nuxt/ui/composables/useOverlay'
import { apiRevision } from '../api/api.ts'
import { useMobileLayout } from '../composables/mobile-layout.ts'
import { useMobileViewport } from '../composables/viewport.ts'
import { notificationSurface } from '../composables/notifications/notification-surface.ts'
import { directoryRequest } from '../composables/terminal/directories.ts'
import { urlRequest } from '../composables/terminal/urls.ts'
import { modalOverKeyboard } from '../composables/terminal/mobile-keyboard.ts'
import { downloadPreview } from '../composables/files/downloads.ts'
import { closeTrustedPreview, trustedPreviewRequest } from '../composables/files/trusted-preview.ts'
import type { Feature } from './view.ts'

/** The Features that have a page of their own over the workspace. */
export type FeaturePage = Exclude<Feature, 'working-set'>

/** Panels and overlays around the canvas: what is open, and what that blocks. */
export const useShellStore = defineStore('shell', () => {
  const mobile = useMobileLayout()
  /** The part of the window the app may draw in, and the CSS variables that follow it. */
  const { viewport, style: viewportStyle } = useMobileViewport(mobile)
  const narrow = useMediaQuery('(max-width: 38.75rem)')
  const { overlays, closeAll } = useOverlay()
  /** The canvas fills the browser window; set by the canvas view that owns the mode. */
  const fullscreen = ref(false)
  const sidebarDrawer = computed(() => mobile.value || narrow.value)
  const sidebarOpen = ref(false)
  const connectionsOpen = ref(false)
  /** The one open menu of the header or the sidebar, by the key it was bound with. */
  const menu = ref('')
  const menuModel = (key: string) =>
    computed({
      get: () => menu.value === key,
      set(open) {
        if (open) menu.value = key
        else if (menu.value === key) menu.value = ''
      },
    })
  const accountMenuOpen = ref(false)
  const settingsOpen = ref(false)
  const route = useRoute()
  const featurePage = computed(() => route.matched[1]?.name as FeaturePage | undefined)
  /** Where Nuxt UI portals overlays: the mounted view's last child, so one layer stacks them. */
  const overlayRoot = shallowRef<HTMLElement>()
  function adoptOverlayRoot(element: unknown) {
    if (element instanceof HTMLElement) overlayRoot.value = element
    else if (!overlayRoot.value?.isConnected) overlayRoot.value = undefined
  }
  /** A dialog other than Settings is open; notifications shown there cannot navigate away. */
  const dialogOpen = computed(() => overlays.some((overlay) => overlay.isOpen))
  /** Any dialog, preview or menu surface that owns keyboard and pointer input. */
  const modalOpen = computed(
    () =>
      dialogOpen.value ||
      settingsOpen.value ||
      accountMenuOpen.value ||
      !!trustedPreviewRequest.value ||
      !!notificationSurface.value ||
      !!directoryRequest.value ||
      !!urlRequest.value ||
      !!downloadPreview.value,
  )

  function closePanels() {
    sidebarOpen.value = false
    connectionsOpen.value = false
  }
  watch(sidebarDrawer, (drawer) => {
    if (!drawer) sidebarOpen.value = false
  })
  // These move or remove what a menu hangs from.
  watch([sidebarOpen, sidebarDrawer, fullscreen], () => {
    menu.value = ''
  })
  watch(connectionsOpen, (open) => {
    if (open && sidebarDrawer.value) sidebarOpen.value = false
  })
  // A modal closes the keyboard, but an open composer keeps its draft and editor across it.
  watch(modalOpen, (open) => modalOverKeyboard(open))
  // A different account or instance: nothing opened for the previous one stays.
  watch(apiRevision, () => {
    closePanels()
    closeAll()
    closeTrustedPreview()
    menu.value = ''
    settingsOpen.value = false
    accountMenuOpen.value = false
    fullscreen.value = false
  })

  return {
    mobile,
    viewport,
    viewportStyle,
    fullscreen,
    sidebarDrawer,
    sidebarOpen,
    connectionsOpen,
    menu,
    menuModel,
    accountMenuOpen,
    settingsOpen,
    featurePage,
    overlayRoot,
    adoptOverlayRoot,
    modalOpen,
    dialogOpen,
    closePanels,
  }
})
