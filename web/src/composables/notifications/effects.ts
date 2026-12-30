import type { CanvasNotification } from '../../../../shared/notification.ts'
import {
  canPlayNotificationSound,
  notificationSystemEnabled,
  playNotificationSound,
  showSystemNotification,
} from './notification-settings.ts'

type Focus = { terminalId: string; paneId?: string }
type Delivery = {
  backend: string
  id: string
  /** When this browser first heard it: only a re-delivery within the window is the same notice. */
  at: number
  sound?: boolean
  system?: boolean
  quiet?: boolean
}
/** How long a notice stays known: far longer than any re-delivery, far shorter than a tab's life. */
const EFFECT_WINDOW_MS = 10_000
const effectsKey = 'canvas:notifications:effects'
const focusKey = 'canvas:notifications:focus'
const badgeKey = 'canvas:notifications:badge-owner'
const ownerKey = (owner: string) => `canvas:notifications:owner:${owner}`

/** The browser releases this lease even when a tab closes without cleanup. */
export function holdNotificationOwner(owner: string) {
  const controller = new AbortController()
  let release = () => {}
  const lifetime = new Promise<void>((resolve) => {
    release = resolve
  })
  if (navigator.locks)
    void navigator.locks
      .request(ownerKey(owner), { signal: controller.signal }, () => lifetime)
      .catch(() => {})
  return () => {
    release()
    controller.abort()
  }
}
async function ownerAlive(owner: unknown) {
  if (typeof owner !== 'string' || !navigator.locks) return false
  const locks = await navigator.locks.query()
  return !!locks.held?.some((lock) => lock.name === ownerKey(owner))
}

async function locked(name: string, action: () => void | Promise<void>) {
  try {
    if (navigator.locks) await navigator.locks.request(name, action)
    else if (document.hasFocus()) await action()
  } catch {
    /* Optional browser effects never interrupt the workspace. */
  }
}
function read(key: string) {
  // A failed read aborts the enclosing locked operation before effects run; it
  // must not look like an empty deduplication ledger and produce duplicates.
  return JSON.parse(localStorage.getItem(key) || 'null')
}

/** Remember only the currently interacting pane, scoped to this frontend origin. */
export function syncNotificationFocus(
  serverInstanceId: string,
  owner: string,
  focus?: Focus,
  valid = () => true,
) {
  return locked(effectsKey, () => {
    // A read pane is foreground in its own visible document, here or in picture-in-picture.
    // A foreground page with no terminal focus still replaces the preceding page's attention.
    // Its later blur may remove only its own record.
    if (valid() && (focus || (document.hasFocus() && !document.hidden)))
      localStorage.setItem(focusKey, JSON.stringify({ backend: serverInstanceId, owner, ...focus }))
    else if (read(focusKey)?.owner === owner) localStorage.removeItem(focusKey)
  })
}

/** The last foreground tab owns the app badge; another tab cannot change it. */
export function updateNotificationBadge(owner: string, count: number, claim: boolean) {
  if (!('setAppBadge' in navigator)) return Promise.resolve()
  return locked(badgeKey, async () => {
    const stored = read(badgeKey)
    if (claim || !(await ownerAlive(stored))) localStorage.setItem(badgeKey, JSON.stringify(owner))
    else if (stored !== owner) return
    await (count ? navigator.setAppBadge(count) : navigator.clearAppBadge())
  })
}
/** Clears the badge this tab owns; the tabs left claim it when they hear of it. */
export function releaseNotificationBadge(owner: string) {
  return locked(badgeKey, async () => {
    if (read(badgeKey) !== owner) return
    localStorage.removeItem(badgeKey)
    await navigator.clearAppBadge()
  })
}
export function isBadgeOwnerChange(event: StorageEvent) {
  return event.key === badgeKey && event.newValue === null
}

type EffectsRecord = { events?: Delivery[]; sounds?: Record<string, number> }

function recentDeliveries(value: EffectsRecord | null, now: number): Delivery[] {
  return Array.isArray(value?.events)
    ? value.events.filter(
        (item: Delivery) =>
          item &&
          typeof item.backend === 'string' &&
          typeof item.id === 'string' &&
          Number.isFinite(item.at) &&
          now - item.at < EFFECT_WINDOW_MS,
      )
    : []
}
function recentSounds(value: EffectsRecord | null, backends: Set<string>, now: number) {
  return new Map(
    Object.entries(value?.sounds || {}).filter(
      (entry): entry is [string, number] =>
        backends.has(entry[0]) &&
        typeof entry[1] === 'number' &&
        Number.isFinite(entry[1]) &&
        now >= entry[1] &&
        now - entry[1] < 750,
    ),
  )
}
async function currentFocus(serverInstanceId: string) {
  const stored = read(focusKey)
  return stored?.backend === serverInstanceId && (await ownerAlive(stored.owner))
    ? (stored as Focus)
    : undefined
}
function attended(focus: Focus | undefined, event: CanvasNotification) {
  return (
    !!focus &&
    !!event.runtimeId &&
    focus.terminalId === event.terminalId &&
    (!event.paneId || event.paneId === focus.paneId)
  )
}
function deliverSound(
  record: Delivery,
  event: CanvasNotification,
  sounds: Map<string, number>,
  backend: string,
  now: number,
) {
  if (record.quiet || record.sound || !canPlayNotificationSound()) return
  if (event.kind !== 'attention' && event.kind !== 'done') return
  if (!sounds.has(backend)) {
    playNotificationSound(event.kind)
    sounds.set(backend, now)
  }
  record.sound = true
}
async function deliverSystem(
  record: Delivery,
  event: CanvasNotification,
  options: { title: string; body: string; url: string; suppressSystem?: boolean; valid(): boolean },
  registration: ServiceWorkerRegistration | undefined,
  foreground: boolean,
  backend: string,
) {
  if (record.quiet || record.system || options.suppressSystem || foreground || !options.valid())
    return
  if (
    !notificationSystemEnabled.value ||
    typeof Notification === 'undefined' ||
    Notification.permission !== 'granted' ||
    !registration?.active
  )
    return
  try {
    await showSystemNotification(registration, options.title, {
      body: options.body,
      tag: `canvas:${backend}:${event.runtimeId || event.connectionId}:${event.paneId || event.terminalId || event.id}`,
      data: {
        type: 'canvas-notification',
        url: options.url,
        serverInstanceId: backend,
        ...(event.runtimeId ? { runtimeId: event.runtimeId } : {}),
        connectionId: event.connectionId,
        terminalId: event.terminalId,
      },
    })
    record.system = true
  } catch {
    /* A different live tab may still deliver this channel. */
  }
}

/** Serialize each channel separately, so a muted tab cannot consume another's sound. */
export async function deliverNotificationEffects(
  serverInstanceId: string,
  event: CanvasNotification,
  options: {
    title: string
    body: string
    url: string
    quiet?: boolean
    suppressSystem?: boolean
    valid(): boolean
  },
) {
  const system =
    notificationSystemEnabled.value &&
    typeof Notification !== 'undefined' &&
    Notification.permission === 'granted'
  const registration =
    system && !options.quiet && !options.suppressSystem
      ? await navigator.serviceWorker?.getRegistration().catch(() => undefined)
      : undefined
  if (!options.valid() || (!options.quiet && !canPlayNotificationSound() && !registration?.active))
    return
  await locked(effectsKey, async () => {
    if (!options.valid()) return
    const value = read(effectsKey)
    const focus = await currentFocus(serverInstanceId)
    if (!options.valid()) return
    // The clock is read once the lookups are done, so a cooldown begins when its effect runs.
    const now = Date.now()
    const recent = recentDeliveries(value, now)
    const record = recent.find(
      (item) => item.backend === serverInstanceId && item.id === event.id,
    ) || {
      backend: serverInstanceId,
      id: event.id,
      at: now,
    }
    if (!recent.includes(record)) recent.push(record)
    const sounds = recentSounds(value, new Set(recent.map((item) => item.backend)), now)
    const focused = attended(focus, event)
    if (options.quiet || (focused && event.kind !== 'done')) record.quiet = true
    deliverSound(record, event, sounds, serverInstanceId, now)
    // A Canvas page in front already shows the toast; only a page put away needs the system.
    await deliverSystem(record, event, options, registration, !!focus, serverInstanceId)
    localStorage.setItem(
      effectsKey,
      JSON.stringify({ events: recent, sounds: Object.fromEntries(sounds) }),
    )
  })
}
