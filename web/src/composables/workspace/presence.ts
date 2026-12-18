import { computed, ref, watch, onScopeDispose } from 'vue'
import {
  useIdle,
  useLocalStorage,
  useIntervalFn,
  watchDebounced,
  useEventListener,
} from '@vueuse/core'
import { api, apiRevision, uuid } from '../../api/api.ts'
import type { DeviceView } from '../../../../shared/presence.ts'
import { browserHints, mobileDevice } from '../mobile-layout.ts'
import type { CanvasScene } from '../canvas/scene/scene.ts'

const deviceIcons: Record<string, string> = {
  monitor: 'i-lucide-monitor',
  smartphone: 'i-lucide-smartphone',
  tablet: 'i-lucide-tablet',
  laptop: 'i-lucide-laptop',
}
const hints = browserHints()
const ua = hints.userAgent
const mobile = mobileDevice(hints)
const system =
  mobile ||
  hints.userAgentData?.platform ||
  ua.match(/Windows|Macintosh|Linux/)?.[0]?.replace('Macintosh', 'macOS')
const browser = /Edg/.test(ua)
  ? 'Edge'
  : /Firefox|FxiOS/.test(ua)
    ? 'Firefox'
    : /Chrome|CriOS/.test(ua)
      ? 'Chrome'
      : /Safari/.test(ua)
        ? 'Safari'
        : ''
export const devicePresets = !mobile
  ? ['monitor', 'laptop', 'tablet', 'smartphone', 'letter']
  : [
      ...(['iPad', 'Android Tablet'].includes(mobile)
        ? ['tablet', 'smartphone']
        : ['smartphone', 'tablet']),
      'laptop',
      'monitor',
      'letter',
    ]

// Keep the last custom picture local when another avatar is selected.
export const device = useLocalStorage('canvas:device', {
  name: [browser, system].filter(Boolean).join(' · ') || 'Canvas',
  avatar: devicePresets[0]!,
  photo: '',
})
export const selectedAvatar = (profile: typeof device.value) =>
  profile.avatar === 'photo' ? profile.photo : profile.avatar
export function avatarProps(name: string, avatar: string) {
  return {
    alt: name,
    text: Array.from(name.trim())[0]?.toUpperCase() || 'C',
    icon: deviceIcons[avatar],
    src: avatar.startsWith('data:') ? avatar : undefined,
  }
}

export function usePresence(scene: CanvasScene) {
  const id = useLocalStorage('canvas:device:id', uuid())
  const tab = uuid()
  const peers = ref<DeviceView[]>([])
  const { idle } = useIdle(120_000)
  const active = computed(
    () =>
      scene.session.authenticated &&
      scene.workspace.pageVisible &&
      !idle.value &&
      !scene.shell.featurePage,
  )
  const view = computed(() => {
    const location = scene.route.current()
    if (!active.value || !location) return
    const { focus } = scene
    const nodeId =
      focus.terminal.value?.id ||
      focus.cardId.value ||
      focus.activeElement.value?.closest<HTMLElement>('.vue-flow__node')?.dataset.id
    const { canvas, camera, page, view } = location
    return {
      id: id.value,
      tab,
      name: device.value.name,
      avatar: selectedAvatar(device.value),
      canvas,
      camera,
      page,
      view,
      nodeId,
    }
  })
  let sequence = 0
  function leave() {
    sequence++
    peers.value = []
    if (scene.session.authenticated)
      void api('/api/presence/' + tab, { method: 'DELETE', keepalive: true }).catch(() => {})
  }
  async function update() {
    const data = view.value
    const frame = scene.paging.frame()
    if (!data || !frame) return
    const current = ++sequence
    try {
      const devices = await api<DeviceView[]>('/api/presence', {
        method: 'POST',
        body: JSON.stringify({ ...data, ...frame }),
      })
      // Heartbeat order changes continuously. Keep targets under the pointer.
      if (current === sequence)
        peers.value = devices.sort(
          (a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
        )
    } catch {
      if (current === sequence) peers.value = []
    }
  }
  watchDebounced(view, () => void update(), { immediate: true, debounce: 450, maxWait: 2000 })
  watch(active, (now, was) => {
    if (was && !now) leave()
  })
  watch(apiRevision, () => {
    sequence++
    peers.value = []
  })
  useIntervalFn(update, 10_000)
  useEventListener(window, 'pagehide', () => {
    if (active.value) leave()
  })
  onScopeDispose(() => {
    if (active.value) leave()
  })
  return peers
}
