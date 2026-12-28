import { computed, shallowRef, watch } from 'vue'
import { useLocalStorage } from '@vueuse/core'
import {
  normalizeApiBase,
  parseInstanceLink,
  type InstanceLink,
} from '../../utils/instances/instance-url.ts'
import { canvasHref } from '../../utils/canvas/canvas-location.ts'
import { forgetInstanceLogin } from '../../utils/instances/instance-session.ts'
import {
  instanceConfiguration,
  type CanvasInstance,
} from '../../utils/instances/instance-config.ts'
import {
  clearInstancePreferences,
  pruneInstancePreferences,
} from '../../utils/local-preferences.ts'
import { isBrowserInstance, newBrowserInstance } from '../../utils/instances/instance-id.ts'
import { forgetInstanceBuild } from './instance-builds.ts'

export type { CanvasInstance } from '../../utils/instances/instance-config.ts'
/** A browser-local key, in its own namespace: no Canvas API ever resolves it. */
function identity() {
  return newBrowserInstance(crypto.getRandomValues(new Uint8Array(12)))
}
export const sameOriginBase = normalizeApiBase(
  new URL(import.meta.env.BASE_URL, location.href).href,
)
const builtinServer = import.meta.env.VITE_CANVAS_BUILTIN_SERVER !== 'false'
const sameOriginInstance: CanvasInstance | undefined = builtinServer
  ? { id: identity(), name: new URL(sameOriginBase).host, base: sameOriginBase, builtin: true }
  : undefined
const stored = useLocalStorage<CanvasInstance[]>('canvas:instances', [])
const savedInstances = computed(() => stored.value.filter(({ id }) => isBrowserInstance(id)))
export const activeInstanceId = useLocalStorage(
  'canvas:active-instance',
  instanceConfiguration(savedInstances.value, '', sameOriginInstance).active.id,
  { listenToStorageChanges: false },
)
const configuration = computed(() =>
  instanceConfiguration(savedInstances.value, activeInstanceId.value, sameOriginInstance),
)
export const instances = computed({
  get: () => configuration.value.instances,
  set: (value: CanvasInstance[]) => {
    stored.value = value
  },
})
watch(
  () =>
    instances.value
      .map((instance) => instance.id)
      .sort()
      .join(','),
  () => pruneInstancePreferences(instances.value),
  { immediate: true },
)
/** The user has saved at least one instance in this browser. */
export const hasSavedInstances = computed(() => savedInstances.value.length > 0)
export const activeInstance = computed(() => configuration.value.active)
export const activeInstanceKey = computed(
  () => `${activeInstance.value.id}:${activeInstance.value.base}`,
)
export const hasActiveInstance = computed(() => !!activeInstance.value.base)
watch(
  activeInstance,
  (instance) => {
    activeInstanceId.value = instance.id
  },
  { immediate: true, flush: 'sync' },
)

export function selectInstance(id: string) {
  if (instances.value.some((instance) => instance.id === id)) activeInstanceId.value = id
}
export function rememberInstance() {
  if (hasActiveInstance.value) stored.value = instances.value
}
export function rememberInstanceUsername(username: string) {
  const instance = activeInstance.value
  if (!instance.base || instance.username === username) return
  instances.value = instances.value.map((item) =>
    item.id === instance.id ? { ...item, username } : item,
  )
}
export function importInstance(value: {
  base: string
  name?: string
  username?: string
}): CanvasInstance {
  const base = normalizeApiBase(value.base)
  const existing = instances.value.find((instance) => instance.base === base)
  if (existing) {
    if (value.username)
      instances.value = instances.value.map((item) =>
        item.id === existing.id ? { ...item, username: value.username } : item,
      )
    selectInstance(existing.id)
    return activeInstance.value
  }
  return saveInstance({
    base,
    name: value.name?.trim() || new URL(base).host,
    username: value.username,
  })
}
export function saveInstance(value: {
  id?: string
  name: string
  base: string
  username?: string
}): CanvasInstance {
  const base = normalizeApiBase(value.base),
    name = value.name.trim()
  if (!name) throw new Error('instances.nameRequired')
  if (instances.value.some((instance) => instance.id !== value.id && instance.base === base))
    throw new Error('instances.duplicate')
  const previous = instances.value.find((instance) => instance.id === value.id)
  if (previous?.builtin && previous.base !== base) throw new Error('instances.readOnly')
  const result: CanvasInstance = { ...previous, id: previous?.id || identity(), name, base }
  if (!previous && value.username) result.username = value.username
  if (previous && previous.base !== base) {
    delete result.username
    forgetInstanceLogin(previous)
    clearInstancePreferences(previous.id)
    forgetInstanceBuild(previous.id)
  }
  instances.value = previous
    ? instances.value.map((instance) => (instance.id === result.id ? result : instance))
    : [...instances.value, result]
  selectInstance(result.id)
  return result
}
export function removeInstance(id: string) {
  const instance = instances.value.find((item) => item.id === id)
  if (!instance || instance.builtin) return
  forgetInstanceLogin(instance)
  clearInstancePreferences(id)
  forgetInstanceBuild(id)
  instances.value = instances.value.filter((instance) => instance.id !== id)
  if (activeInstanceId.value === id)
    activeInstanceId.value = instances.value[0]?.id || sameOriginInstance?.id || ''
}

/** A shared link to a server this browser does not know waits for confirmation. */
export const pendingInstanceLink = shallowRef<{ server: InstanceLink; hash: string }>()
const link = parseInstanceLink(location.href)
export const invalidInstanceLink = !!link?.invalid
if (link) {
  history.replaceState(history.state, '', `${link.url.pathname}${link.url.search}${link.url.hash}`)
  if (link.server) {
    const known = instances.value.find((instance) => instance.base === link.server!.base)
    if (known) {
      selectInstance(known.id)
      const hash = linkHash(known.id, link.url.hash)
      if (hash !== link.url.hash)
        history.replaceState(history.state, '', `${link.url.pathname}${link.url.search}${hash}`)
    } else pendingInstanceLink.value = { server: link.server, hash: link.url.hash }
  }
}
function linkHash(instance: string, hash: string) {
  return hash.startsWith(`#/i/${instance}/`) ? hash : canvasHref({ instance, canvas: 'overview' })
}
export function acceptInstanceLink() {
  const pending = pendingInstanceLink.value
  if (!pending) return
  pendingInstanceLink.value = undefined
  const instance = importInstance(pending.server).id
  const hash = linkHash(instance, pending.hash)
  history.replaceState(history.state, '', `${location.pathname}${location.search}${hash}`)
}
export function dismissInstanceLink() {
  pendingInstanceLink.value = undefined
}
