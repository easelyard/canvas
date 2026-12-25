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
    const storedFocus = read(focusKey)
    const focus: Focus | undefined =
      storedFocus?.backend === serverInstanceId && (await ownerAlive(storedFocus.owner))
        ? storedFocus
        : undefined
    if (!options.valid()) return
    // The clock is read once the lookups are done, so a cooldown begins when its effect runs.
    const now = Date.now()
    const recent: Delivery[] = Array.isArray(value?.events)
      ? value.events.filter(
          (item: Delivery) =>
            item &&
            typeof item.backend === 'string' &&
            typeof item.id === 'string' &&
            Number.isFinite(item.at) &&
            now - item.at < EFFECT_WINDOW_MS,
        )
      : []
    const record = recent.find(
      (item) => item.backend === serverInstanceId && item.id === event.id,
    ) || {
      backend: serverInstanceId,
      id: event.id,
      at: now,
    }
    if (!recent.includes(record)) recent.push(record)
    const backends = new Set(recent.map((item) => item.backend))
    const sounds = new Map(
      Object.entries(value?.sounds || {}).filter(
        (entry): entry is [string, number] =>
          backends.has(entry[0]) &&
          typeof entry[1] === 'number' &&
          Number.isFinite(entry[1]) &&
          now >= entry[1] &&
          now - entry[1] < 750,
      ),
    )
    const attended =
      !!focus &&
      !!event.runtimeId &&
      focus.terminalId === event.terminalId &&
      (!event.paneId || event.paneId === focus.paneId)
    if (options.quiet || (attended && event.kind !== 'done')) record.quiet = true
    if (
      !record.quiet &&
      !record.sound &&
      canPlayNotificationSound() &&
      (event.kind === 'attention' || event.kind === 'done')
    ) {
      if (!sounds.has(serverInstanceId)) {
        playNotificationSound(event.kind)
        sounds.set(serverInstanceId, now)
      }
      record.sound = true
    }
    if (
      !record.quiet &&
      !record.system &&
      !options.suppressSystem &&
      !attended &&
      options.valid() &&
      notificationSystemEnabled.value &&
      typeof Notification !== 'undefined' &&
      Notification.permission === 'granted' &&
      registration?.active
    ) {
      try {
        await showSystemNotification(registration, options.title, {
          body: options.body,
          tag: `canvas:${serverInstanceId}:${event.runtimeId || event.connectionId}:${event.paneId || event.terminalId || event.id}`,
          data: {
            type: 'canvas-notification',
            url: options.url,
            serverInstanceId,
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
    localStorage.setItem(
      effectsKey,
      JSON.stringify({ events: recent, sounds: Object.fromEntries(sounds) }),
    )
  })
}
