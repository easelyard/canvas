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
import { onBeforeRouteLeave, onBeforeRouteUpdate, useRouter } from 'vue-router'
import { isCurrentApi } from '../../../api/api.ts'
import { notify } from '../../notify.ts'
import { useReducedMotion } from '../../reduced-motion.ts'
import { usePeers } from '../../devices/presence-peers.ts'
import { usePresenceReport } from '../../devices/presence-report.ts'
import { usePreferencePruning } from '../../workspace/preference-pruning.ts'
import type SettingsDialog from '../../../components/settings/SettingsDialog.vue'
import { useCardRemovalUndo } from '../card-removal-undo.ts'
import { isSystemCanvas } from '../../../../../shared/system-canvases.ts'
import type { CanvasTarget } from '../../../utils/canvas/canvas-jump.ts'
import { useEditsStore } from '../../../stores/edits.ts'
import { useSessionStore } from '../../../stores/session.ts'
import { useShellStore, type ScanTarget } from '../../../stores/shell.ts'
import { useViewStore } from '../../../stores/view.ts'
import { useWorkspaceStore } from '../../../stores/workspace.ts'
import {
  createFeatureHeader,
  provideFeatureHeader,
  type FeatureHeaderController,
} from '../../feature/feature-header.ts'
import { useCanvasBackground, type CanvasBackground } from './background.ts'
import { useCanvasCamera, type CanvasCamera } from './camera.ts'
import { useCardActions, type CardActions } from './cards.ts'
import { useFileDrop, type FileDrop } from './file-drop.ts'
import { useCardFocus, type CardFocus } from './focus.ts'
import { useCanvasGraph, type CanvasGraph } from './graph.ts'
import { useCanvasKeyboard } from './keyboard.ts'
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
  /** The minimap is expanded over the canvas. Closing it ends the preview of a device in it. */
  minimapOpen: Ref<boolean>
  peers: ReturnType<typeof usePeers>
  presence: ReturnType<typeof usePresenceReport>
  /** Controls contributed by the open global Feature page (Assets, Automation) to the app header. */
  featureHeader: FeatureHeaderController
  dialogs: {
    settingsDialog: Ref<InstanceType<typeof SettingsDialog> | undefined>
    settings(): void
    closeSettings(): void
    scan(target: ScanTarget): void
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
  fileDrop: FileDrop
  background: CanvasBackground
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
  const minimapOpen = ref(false)
  scene.minimapOpen = computed({
    get: () => minimapOpen.value,
    set(open) {
      minimapOpen.value = open
      if (!open) scene.peers.preview.value = ''
    },
  })
  scene.name = computed(() => workspace.canvasName(route.canvasId.value))

  const settingsDialog = shallowRef<InstanceType<typeof SettingsDialog>>()
  scene.dialogs = {
    settingsDialog,
    settings() {
      shell.closePanels()
      shell.menu = ''
      shell.settingsOpen = true
    },
    closeSettings: () => settingsDialog.value?.close(),
    scan(target) {
      shell.scanTarget = target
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

  // State first; the parts below only read one another lazily.
  scene.focus = useCardFocus(scene)
  scene.layout = useCanvasLayout(scene)
  scene.paging = useCanvasPaging(scene)
  scene.morph = useCanvasMorph(scene)
  scene.windows = useCanvasWindows(scene)
  scene.reveal = useWindowReveal(scene)
  scene.cards = useCardActions(scene)
  scene.fileDrop = useFileDrop(scene)
  scene.camera = useCanvasCamera(scene)
  scene.graph = useCanvasGraph(scene)
  scene.peers = usePeers(scene)
  scene.presence = usePresenceReport(scene)
  scene.background = useCanvasBackground(scene)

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
        shell.menu = ''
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
      shell.menu = ''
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

  useCanvasKeyboard(scene)

  return scene
}
