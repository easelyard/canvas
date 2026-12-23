import {
  computed,
  inject,
  onScopeDispose,
  provide,
  ref,
  shallowRef,
  watch,
  type InjectionKey,
  type Ref,
} from 'vue'
import { useVueFlow } from '@vue-flow/core'
import { useEventListener } from '@vueuse/core'
import { onBeforeRouteLeave, onBeforeRouteUpdate, useRouter } from 'vue-router'
import { isCurrentApi } from '../../../api/api.ts'
import { notify } from '../../notify.ts'
import { useReducedMotion } from '../../reduced-motion.ts'
import { addWindows } from '../../workspace/dialogs.ts'
import type { MembershipTarget } from '../../workspace/membership-actions.ts'
import { usePresence } from '../../workspace/presence.ts'
import { usePreferencePruning } from '../../workspace/preference-pruning.ts'
import type SettingsDialog from '../../../components/settings/SettingsDialog.vue'
import { useCardRemovalUndo } from '../card-removal-undo.ts'
import { isSystemCanvas } from '../../../utils/canvas/canvas-location.ts'
import type { CanvasTarget } from '../../../utils/canvas/canvas-jump.ts'
import { useEditsStore } from '../../../stores/edits.ts'
import { useSessionStore } from '../../../stores/session.ts'
import { useShellStore, type ScanTarget } from '../../../stores/shell.ts'
import { useViewStore } from '../../../stores/view.ts'
import { useWorkspaceStore } from '../../../stores/workspace.ts'
import type { Canvas } from '../../../api/types.ts'
import { useBackgroundUrl } from '../../workspace/backgrounds.ts'
import { useMica, type Mica } from '../mica.ts'
import {
  createFeatureHeader,
  provideFeatureHeader,
  type FeatureHeaderController,
} from '../../workspace/feature-header.ts'
import { useCanvasCamera, type CanvasCamera } from './camera.ts'
import { useCardActions, type CardActions } from './cards.ts'
import { useCardFocus, type CardFocus } from './focus.ts'
import { useCanvasGraph, type CanvasGraph } from './graph.ts'
import { useCanvasLayout, type CanvasLayout } from './layout.ts'
import { useCanvasMorph, type CanvasMorph } from './morph.ts'
import { useCanvasPaging, type CanvasPaging } from './paging.ts'
import { useWindowReveal, type WindowReveal } from './reveal.ts'
import { useCanvasRoute, type CanvasRoute } from './route.ts'
import { useCanvasWindows, type CanvasWindows } from './windows.ts'

function stores() {
  return {
    workspace: useWorkspaceStore(),
    session: useSessionStore(),
    edits: useEditsStore(),
    shell: useShellStore(),
    view: useViewStore(),
  }
}
function menus() {
  return {
    display: ref(false),
    minimap: ref(false),
    canvas: ref(false),
    create: ref(false),
    featureMenu: ref(''),
  }
}

/**
 * Everything one canvas page shares. Each part owns one concern and reaches the
 * others through the scene, only from inside its functions, watchers and computeds.
 */
export interface CanvasScene extends ReturnType<typeof stores> {
  flow: ReturnType<typeof useVueFlow>
  /** The element the graph is drawn in; its size is the camera's frame. */
  surface: Ref<HTMLElement | undefined>
  reducedMotion: Readonly<Ref<boolean>>
  route: CanvasRoute
  /** Overview and the working set lay themselves out; only custom canvases are arranged by hand. */
  kind: Readonly<Ref<'overview' | 'working-set' | 'custom'>>
  custom: Readonly<Ref<boolean>>
  /** The custom canvas being shown. */
  canvas: Readonly<Ref<ReturnType<typeof useWorkspaceStore>['canvases'][number] | undefined>>
  name: Readonly<Ref<string>>
  menus: ReturnType<typeof menus>
  presence: ReturnType<typeof usePresence>
  /** Controls contributed by the open global Feature page (Assets, Automation) to the app header. */
  featureHeader: FeatureHeaderController
  dialogs: {
    settingsDialog: Ref<InstanceType<typeof SettingsDialog> | undefined>
    settings(): void
    closeSettings(): void
    scan(target: ScanTarget): void
    addWindows: typeof addWindows
    /** Opens the canvases chooser over the scene, where the dialog can reach the scene it needs. */
    canvasMembership(request: { target: MembershipTarget }): void
  }
  removalUndo: ReturnType<typeof useCardRemovalUndo>
  focus: CardFocus
  graph: CanvasGraph
  paging: CanvasPaging
  camera: CanvasCamera
  morph: CanvasMorph
  layout: CanvasLayout
  windows: CanvasWindows
  reveal: WindowReveal
  cards: CardActions
  background: Readonly<Ref<Canvas['background']>>
  backgroundUrl: Readonly<Ref<string>>
  mica: Mica
  /** Open a canvas, saving what the current one has pending first. */
  visit(canvasId: string, target?: CanvasTarget): Promise<void>
}

const sceneKey: InjectionKey<CanvasScene> = Symbol('canvas-scene')
/** The canvas shown, for what opens outside the page's tree: a dialog the overlay host mounts. */
let current: CanvasScene | undefined
export function useCanvasScene() {
  const scene = inject(sceneKey) ?? current
  if (!scene) throw new Error('No canvas scene is provided')
  return scene
}

export function createCanvasScene(): CanvasScene {
  const router = useRouter()
  // The remaining parts are attached below, in dependency order.
  const scene = {
    ...stores(),
    flow: useVueFlow(),
    surface: ref<HTMLElement>(),
    reducedMotion: useReducedMotion(),
    route: useCanvasRoute(),
    menus: menus(),
    featureHeader: createFeatureHeader(),
  } as unknown as CanvasScene
  const { workspace, session, edits, shell, route } = scene
  provide(sceneKey, scene)
  provideFeatureHeader(scene.featureHeader)
  current = scene
  onScopeDispose(() => {
    if (current === scene) current = undefined
  })

  scene.kind = computed(() =>
    isSystemCanvas(route.canvasId.value) ? route.canvasId.value : 'custom',
  )
  scene.custom = computed(() => scene.kind.value === 'custom')
  scene.canvas = computed(() =>
    workspace.canvases.find((canvas) => canvas.id === route.canvasId.value),
  )
  scene.name = computed(() => workspace.canvasName(route.canvasId.value))

  const settingsDialog = shallowRef<InstanceType<typeof SettingsDialog>>()
  scene.dialogs = {
    settingsDialog,
    settings() {
      shell.closePanels()
      scene.menus.canvas.value = false
      shell.settingsOpen = true
    },
    closeSettings: () => settingsDialog.value?.close(),
    scan(target) {
      shell.scanTarget = target
    },
    addWindows,
    canvasMembership(request) {
      shell.membershipTarget = request.target
    },
  }
  const pruning = usePreferencePruning(() => scene.removalUndo?.preferences())
  scene.removalUndo = useCardRemovalUndo({
    sync: workspace.sync,
    released: (context) => {
      if (isCurrentApi(context)) pruning.pruneCards()
    },
    error: notify.error,
  })
  watch(
    scene.removalUndo.count,
    (count) => {
      shell.pinnedToasts = count
    },
    { immediate: true },
  )

  // State first; the parts below only read one another lazily.
  scene.focus = useCardFocus(scene)
  scene.layout = useCanvasLayout(scene)
  scene.paging = useCanvasPaging(scene)
  scene.morph = useCanvasMorph(scene)
  scene.windows = useCanvasWindows(scene)
  scene.reveal = useWindowReveal(scene)
  scene.cards = useCardActions(scene)
  scene.camera = useCanvasCamera(scene)
  scene.graph = useCanvasGraph(scene)
  scene.presence = usePresence(scene)
  // Panning changes only the camera. Reuse the measured node geometry across frames.
  const geometry = computed(() =>
    scene.flow.getNodes.value.map(({ computedPosition, dimensions }) => [
      computedPosition.x,
      computedPosition.y,
      dimensions.width,
      dimensions.height,
    ]),
  )
  scene.background = computed(() =>
    scene.kind.value === 'custom'
      ? scene.canvas.value?.background
      : workspace.systemBackgrounds[scene.kind.value],
  )
  const opacity = computed(() => (scene.background.value?.opacity ?? 0) * scene.view.micaStrength)
  const { url, material } = useBackgroundUrl(
    () => scene.background.value?.url,
    () => opacity.value > 0,
  )
  scene.backgroundUrl = url
  scene.mica = useMica(scene.surface, material, opacity, () => [
    scene.flow.viewport.value,
    geometry.value,
  ])

  scene.visit = async (canvasId, target) => {
    if (!scene.reveal.target(canvasId, false)) scene.reveal.cancel()
    scene.focus.clearContent()
    scene.windows.cancelReveal()
    shell.sidebarOpen = false
    if (!shell.featurePage && canvasId === route.canvasId.value) {
      scene.morph.cancel()
      await scene.focus.dismiss()
      if (target) await scene.camera.locate(target)
      return
    }
    void edits.flushNotes(route.canvasId.value)
    await scene.camera.save()
    await route.visit(canvasId, target)
  }

  // Leaving: unsaved layout drafts decide first, then the canvas plays out.
  onScopeDispose(session.onBeforeLeave(scene.layout.leave))
  route.onAborted(scene.morph.cancel)
  onBeforeRouteLeave(() => session.canLeave())
  onBeforeRouteUpdate(async (to, from) => {
    if (to.params.instance !== from.params.instance) return session.canLeave()
    const next = String(to.params.canvas)
    const switching = next !== from.params.canvas
    const covering = from.name === 'canvas' && to.name !== 'canvas'
    if (!switching && !covering) return true
    if (!(await scene.layout.leave())) return false
    if (switching) scene.presence.flushNavigation()
    // Stop the camera before navigation detaches the graph it is animating.
    scene.camera.halt()
    scene.focus.clearContent()
    scene.windows.cancelReveal()
    if (to.name !== 'canvas' || !scene.reveal.target(next, false)) scene.reveal.cancel()
    if (!switching) {
      await scene.focus.dismiss()
      return true
    }
    if (scene.focus.cardId.value) void edits.flushNotes(String(from.params.canvas))
    return (
      (await scene.morph.leave(next, route.pendingTarget(to.fullPath)?.anchor)) ||
      !route.pending(to.fullPath)
    )
  })

  // Arriving: every request starts from the canvas itself, then finds its camera.
  let shown = ''
  watch(
    route.request,
    (request) => {
      if (!request) return
      const switched = shown !== request.location.canvas
      shown = request.location.canvas
      scene.camera.halt()
      scene.focus.clearContent()
      scene.windows.cancelReveal()
      scene.focus.reset()
      if (!request.anchor) scene.reveal.cancelJump()
      scene.paging.reset(request.location.view === 'paged')
      if (switched) {
        scene.layout.endGesture()
        scene.windows.forget()
        scene.menus.display.value = scene.menus.canvas.value = scene.menus.create.value = false
        scene.menus.featureMenu.value = ''
        shell.scanTarget = null
        scene.graph.rebuild()
      } else scene.morph.cancel()
      void scene.camera.restore(!switched)
    },
    { immediate: true },
  )
  watch(
    () => workspace.topologyLoaded,
    (loaded) => {
      if (loaded) void scene.camera.restore()
    },
  )
  // A canvas that no longer exists (deleted here or by a peer) gives way to Overview.
  watch(
    () => !!workspace.state && scene.custom.value && !scene.canvas.value,
    (missing) => {
      if (missing) void router.replace({ params: { canvas: 'overview' } })
    },
    { immediate: true },
  )

  watch(
    () => shell.featurePage,
    (feature) => {
      if (feature) scene.morph.cancel()
      scene.menus.display.value = false
      scene.menus.featureMenu.value = ''
      scene.menus.create.value = false
      scene.menus.canvas.value = false
      // Canvas fullscreen hides the application header, where global Feature pages put their bar.
      if (feature && shell.fullscreen) void scene.camera.navigation.exitFullscreen()
    },
  )
  watch(
    [() => scene.view.features, () => shell.featurePage],
    ([features, page]) => {
      if (page && !features.includes(page))
        void router.replace({ name: 'canvas', query: router.currentRoute.value.query })
      if (!features.includes('assets') && scene.focus.card.value?.type === 'asset')
        void scene.focus.dismissCard()
    },
    { immediate: true },
  )

  useEventListener(window, 'keydown', (event) => {
    if (event.isComposing || event.keyCode === 229 || shell.modalOpen) return
    const target = event.target instanceof Element ? event.target : undefined
    // ProseMirror consumes Escape; from a maximized note's body it still leaves the note.
    const noteEscape =
      event.key === 'Escape' && !!scene.focus.cardId.value && !!target?.closest('.note-card')
    if (event.defaultPrevented && !noteEscape) return
    if (
      event.key === 'Escape' &&
      event.composedPath().some((item) => item instanceof Element && item.role === 'menu')
    )
      return
    if (scene.menus.minimap.value) {
      if (event.key === 'Escape') {
        event.preventDefault()
        scene.menus.minimap.value = false
      }
      return
    }
    const panelOpen = shell.sidebarOpen || shell.connectionsOpen
    if (scene.layout.editing.value && event.key === 'Escape' && !panelOpen) {
      event.preventDefault()
      void scene.layout.leave()
      return
    }
    if (
      target?.closest('.terminal-surface') ||
      (target?.closest('.note-card input, .note-card [contenteditable="true"]') &&
        !(scene.focus.cardId.value && event.key === 'Escape'))
    )
      return
    if (
      scene.paging.active.value &&
      !shell.featurePage &&
      !scene.focus.terminal.value &&
      !panelOpen &&
      !scene.menus.display.value &&
      !scene.menus.canvas.value &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.metaKey &&
      !target?.closest('input, textarea, select, button, a, [contenteditable="true"]')
    ) {
      const direction = scene.paging.directions.value.find((item) => item.key === event.key)
      if (direction) {
        event.preventDefault()
        if (!event.repeat) scene.paging.move(direction.direction)
        return
      }
    }
    if (event.key !== 'Escape') return
    if (shell.sidebarOpen) shell.sidebarOpen = false
    else if (scene.focus.terminal.value) void scene.focus.restoreTerminal()
    else if (scene.focus.cardId.value) {
      event.preventDefault()
      void scene.focus.restoreCard()
    } else shell.connectionsOpen = false
  })

  return scene
}
