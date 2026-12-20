import { watch } from 'vue'
import {
  createRouter,
  createWebHashHistory,
  type RouteLocationRaw,
  type RouteLocationNormalized,
} from 'vue-router'
import { idSource } from '../../../shared/ids.ts'
import {
  canvasPattern,
  locationQuery,
  recallLastCanvasLocation,
} from '../utils/canvas/canvas-location.ts'
import { instancePattern } from '../utils/instances/instance-id.ts'
import {
  activeInstance,
  hasActiveInstance,
  hasSavedInstances,
  instances,
  invalidInstanceLink,
  selectInstance,
} from '../composables/instances/instances.ts'
import { useSessionStore } from '../stores/session.ts'

/** Where this browser last was on an instance. */
function lastRoute(instance: string): RouteLocationRaw {
  const location = recallLastCanvasLocation(localStorage, instance)
  return {
    name: 'canvas',
    params: { instance, canvas: location.canvas },
    query: locationQuery(location),
  }
}
const known = (id: unknown): id is string =>
  typeof id === 'string' && instances.value.some((instance) => instance.id === id)

const detail = ({ params }: RouteLocationNormalized) => ({ focus: params.focus })

// Feature pages share their parent canvas and its camera. Only the child view changes.
export const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    {
      path: '/',
      name: 'home',
      component: () => import('../pages/SignInPage.vue'),
      beforeEnter: () => (hasActiveInstance.value ? lastRoute(activeInstance.value.id) : true),
    },
    {
      path: `/i/:instance(${instancePattern})`,
      name: 'instance',
      redirect: (to) => lastRoute(String(to.params.instance)),
    },
    {
      path: `/i/:instance(${instancePattern})/:canvas(${canvasPattern})`,
      name: 'canvas',
      component: () => import('../pages/WorkspacePage.vue'),
      children: [
        {
          name: 'assets',
          path: 'assets',
          component: () => import('../components/files/AssetTimeline.vue'),
        },
        {
          name: 'notes',
          path: `notes/:focus(${idSource('note')})?`,
          component: () => import('../components/notes/NotesPage.vue'),
          props: detail,
        },
        {
          name: 'devices',
          path: `devices/:focus(${idSource('device')})?`,
          component: () => import('../components/workspace/DevicesPage.vue'),
          props: detail,
        },
        {
          name: 'automation',
          path: `automation/:focus(${idSource('session')})?/:objectId?`,
          component: () => import('../components/workspace/AutomationPage.vue'),
          props: (route) => ({ ...detail(route), objectId: route.params.objectId }),
        },
      ],
    },
    { path: '/:unmatched(.*)*', redirect: '/' },
  ],
})

/** Keep the active instance and the address in step, and check each instance once chosen. */
export function followInstance() {
  const session = useSessionStore()
  router.beforeEach(async (to, from) => {
    // An address for an instance this browser does not know signs nothing in or out,
    // but the work on the current one must be stored before it is put away.
    const unknown = !!to.params.instance && !known(to.params.instance)
    // Before anything is saved, the built-in instance has a new identity on every load,
    // so an address from an earlier load names nothing: start over.
    if (unknown && !hasSavedInstances.value) return { name: 'home' }
    if (unknown && to.params.instance !== from.params.instance) return session.canLeave()
  })
  router.afterEach((to, _from, failure) => {
    if (failure) return
    const id = to.params.instance
    const wasUnknown = !!session.unknownInstance
    session.unknownInstance = id && !known(id) ? String(id) : undefined
    if (session.unknownInstance) session.suspend()
    else if (known(id) && id !== activeInstance.value.id) selectInstance(id)
    else if (wasUnknown) void session.activate()
  })
  watch(
    () => `${activeInstance.value.id}:${activeInstance.value.base}`,
    () => {
      const id = activeInstance.value.id
      if (router.currentRoute.value.params.instance !== id)
        void router.push(hasActiveInstance.value ? lastRoute(id) : { name: 'home' })
      void session.activate()
    },
    { flush: 'sync' },
  )
  return router.isReady().then(() => {
    if (session.unknownInstance || invalidInstanceLink) session.suspend()
    // Selecting the instance the address names has already started its check.
    else if (!session.ready) void session.activate()
  })
}
