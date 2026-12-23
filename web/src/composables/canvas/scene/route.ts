import { computed, onScopeDispose, shallowRef, watch } from 'vue'
import { createEventHook } from '@vueuse/core'
import { useRoute, useRouter } from 'vue-router'
import {
  locationQuery,
  parseLocation,
  recallCanvasLocation,
  rememberCanvasLocation,
  type CanvasLocation,
} from '../../../utils/canvas/canvas-location.ts'
import type { CanvasTarget } from '../../../utils/canvas/canvas-jump.ts'
import type { FeaturePage } from '../../../stores/shell.ts'
import { useWorkspaceStore } from '../../../stores/workspace.ts'

/** A link, history entry or visit. Only the camera it settles on survives the visit. */
export type CanvasRequest = { location: CanvasLocation } & CanvasTarget

export function useCanvasRoute() {
  const route = useRoute(),
    router = useRouter(),
    workspace = useWorkspaceStore()
  const instanceId = computed(() => String(route.params.instance))
  const canvasId = computed(() => String(route.params.canvas))
  const current = () => parseLocation(instanceId.value, canvasId.value, route.query)
  const request = shallowRef<CanvasRequest>()
  let visit: { path: string; target?: CanvasTarget } | undefined
  /** Addresses this composable is writing itself; their route updates are not requests. */
  const writing = new Set<string>()
  let arriving: string | undefined
  const aborted = createEventHook<void>()
  onScopeDispose(
    router.beforeEach((to) => {
      if (!writing.has(to.fullPath)) arriving = to.fullPath
    }),
  )
  onScopeDispose(
    router.afterEach((to, _from, failure) => {
      if (arriving !== to.fullPath) return
      arriving = undefined
      if (failure) void aborted.trigger()
    }),
  )

  // A Feature covers the canvas. Moving through it leaves that canvas mounted and undisturbed.
  watch(
    router.currentRoute,
    (to, from) => {
      if (writing.has(to.fullPath)) return
      if (to.name !== 'canvas' && from?.params.canvas === to.params.canvas) return
      const location = current()
      request.value = location && { location, ...(to.fullPath === visit?.path && visit.target) }
    },
    { immediate: true, flush: 'sync' },
  )

  /** A hidden canvas never overwrites either the address or the remembered view. */
  async function write(location: CanvasLocation, remember = workspace.pageVisible) {
    if (arriving || route.name !== 'canvas' || location.canvas !== canvasId.value) return
    if (remember) rememberCanvasLocation(localStorage, location)
    const next = { query: locationQuery(location) }
    const path = router.resolve(next).fullPath
    if (path === route.fullPath || writing.has(path)) return
    writing.add(path)
    try {
      await router.replace(next)
    } finally {
      writing.delete(path)
    }
  }

  function feature(name: FeaturePage, focus?: string, objectId?: string) {
    return router.push({ name, params: { focus, objectId }, query: route.query })
  }

  /** Back to the parent, including from a direct link. A deleted item is replaced in place. */
  function parent(focus?: string, missing = false) {
    const next = { name: route.name!, params: { focus }, query: route.query }
    if (missing) void router.replace(next)
    else if (router.options.history.state.back === router.resolve(next).fullPath) router.back()
    else void router.push(next)
  }

  return {
    instanceId,
    canvasId,
    current,
    request,
    feature,
    parent,
    onAborted: aborted.on,
    pending: (path: string) => arriving === path,
    pendingTarget: (path: string) => (path === visit?.path ? visit.target : undefined),
    /** From a Feature, resume this tab's own canvas before consulting browser storage. */
    async visit(canvas: string, target?: CanvasTarget) {
      const instance = instanceId.value
      const location =
        !target &&
        (canvas === canvasId.value
          ? current()
          : recallCanvasLocation(localStorage, instance, canvas))
      const next = {
        name: 'canvas',
        params: { instance, canvas },
        query: locationQuery(
          location || { instance, canvas, view: target?.view, page: target?.page },
        ),
      }
      const entry = (visit = { path: router.resolve(next).fullPath, target })
      await router.push(next)
      if (visit === entry) visit = undefined
    },
    save(location: CanvasLocation, remember?: boolean) {
      if (!request.value && location.instance === instanceId.value) return write(location, remember)
    },
    /** The request reached its camera: the address now names where the view actually is. */
    restored(applied: CanvasRequest | undefined, actual: CanvasLocation) {
      if (!applied || request.value !== applied || actual.instance !== instanceId.value) return
      request.value = undefined
      void write(actual)
    },
  }
}
export type CanvasRoute = ReturnType<typeof useCanvasRoute>
