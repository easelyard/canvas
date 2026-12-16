<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, watch } from 'vue'
import { useEventListener } from '@vueuse/core'
import { useI18n } from 'vue-i18n'
import { useToast, type Toast } from '@nuxt/ui/composables/useToast'
import type { CanvasNotification } from '../../../../shared/notification'
import type { RuntimeResource } from '../../api/types'
import { sameCompletion } from '../../../../shared/completion'
import { samePane, type PaneFocus } from '../../utils/workspace/completion-focus'
import { apiContext, isCurrentApi, uuid } from '../../api/api'
import {
  attentionSummary,
  faviconStatus,
  isCanvasNotification,
  isNotice,
  notificationKey,
  notificationTarget,
  notificationCurrent,
  notificationStands,
} from '../../utils/notifications/notification-model'
import {
  deliverNotificationEffects,
  holdNotificationOwner,
  isBadgeOwnerChange,
  syncNotificationFocus,
  updateNotificationBadge,
} from '../../utils/notifications/notification-effects'
import {
  notificationSoundEnabled,
  refreshNotificationPermission,
  unlockNotificationSound,
} from '../../composables/notifications/notification-settings'
import { windowLabel } from '../../utils/workspace/window-title'
import { toastAction } from '../../composables/notify'
import { agentNotificationAllowed, useDnd } from '../../composables/workspace/dnd'
import { canvasHref } from '../../utils/canvas/canvas-location'
import { useWorkspaceStore } from '../../stores/workspace'
import { useViewStore } from '../../stores/view'
import canvasIcon from '../../../public/icons/canvas.svg?raw'

const props = defineProps<{
  instanceId: string
  serverInstanceId: string
  resources: RuntimeResource[]
  displayResources: RuntimeResource[]
  focus?: PaneFocus
  actionsAvailable: boolean
  refresh(): Promise<void>
}>()
const emit = defineEmits<{ open: [event: CanvasNotification]; go: [event: CanvasNotification] }>()
const { t } = useI18n()
const toast = useToast(),
  context = apiContext()
const workspace = useWorkspaceStore()
const view = useViewStore()
const dnd = useDnd(props.instanceId)
/** An agent's own status change, as opposed to a notice a program asked for or an update. */
function agentNotice(event: CanvasNotification) {
  return (event.kind === 'attention' || event.kind === 'done') && event.origin !== 'program'
}
/** A quieted terminal interrupts nothing; one awake canvas showing it is enough to push. */
function agentMuted(runtimeId: string, windowId: string) {
  return !agentNotificationAllowed({
    windowMuted: dnd.windowMuted(runtimeId, windowId),
    canvases: workspace.windowCanvases(runtimeId, windowId).map((canvas) => canvas.id),
    canvasMuted: dnd.canvasMuted,
  })
}
const agentAllowed = (event: CanvasNotification) =>
  !event.runtimeId || !agentMuted(event.runtimeId, event.windowId ?? '')
const owner = uuid(),
  toastPrefix = `notification:${context.revision}:${props.serverInstanceId}:`
let releaseOwner = holdNotificationOwner(owner),
  pageActive = true
interface Notice {
  event: CanvasNotification
  focus?: PaneFocus
  dismissed?: boolean
  /** The toast showing it, if one was shown. */
  toast?: string
}
const active = new Map<string, Notice>()
const pending = new Map<
  string,
  { event: CanvasNotification; expires: number; notBefore?: number; focus?: PaneFocus }
>()
let timer: ReturnType<typeof setTimeout> | undefined,
  disposed = false
const summary = computed(() => attentionSummary(props.displayResources, agentMuted))
const icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]')
const originalIcon = `${import.meta.env.BASE_URL}icons/canvas.svg`
// The favicon is a standalone SVG on a permanently dark tile.
const badgeColors = {
  error: '#f38ba8',
  attention: '#f38ba8',
  working: '#f9e2af',
  done: '#94e2d5',
  idle: '#a6e3a1',
  unknown: '#6c7086',
}
const favicon = computed(() => {
  const status = faviconStatus(props.displayResources, agentMuted)
  return status
    ? `data:image/svg+xml,${encodeURIComponent(
        canvasIcon.replace(
          '</svg>',
          `<circle cx="51" cy="51" r="11" fill="${badgeColors[status]}" stroke="#15191d" stroke-width="4"/></svg>`,
        ),
      )}`
    : originalIcon
})
// Mount after the preceding instance restores its icon during unmount.
onMounted(() =>
  watch(
    favicon,
    (value) => {
      if (icon) {
        icon.type = 'image/svg+xml'
        icon.href = value
      }
    },
    { immediate: true },
  ),
)

function current() {
  return !disposed && pageActive && isCurrentApi(context)
}
/** Whether the Runtime a terminal notice names is there and reachable now. */
function online(runtimeId?: string) {
  return props.resources.some(
    (runtime) => runtime.id === runtimeId && runtime.status === 'online' && !runtime.error,
  )
}
function syncFocus() {
  void syncNotificationFocus(props.serverInstanceId, owner, props.focus, current)
}
// A page already in front records its focus for this backend now, not at its next change.
onMounted(syncFocus)
function interacting(event: CanvasNotification) {
  const focus = props.focus
  return (
    !!focus &&
    focus.runtimeId === event.runtimeId &&
    focus.windowId === event.windowId &&
    (!event.paneId || focus.paneId === event.paneId)
  )
}
function noticeValid(notice: Notice) {
  return (
    current() &&
    !notice.dismissed &&
    notificationCurrent(notice.event, props.resources) &&
    (notice.focus ? samePane(notice.focus, props.focus) : !interacting(notice.event))
  )
}
function toastValid(notice: Notice) {
  return notice.event.kind === 'attention'
    ? noticeValid(notice)
    : current() && !notice.dismissed && notificationStands(notice.event, props.resources)
}
function acceptsToast(id: string | number) {
  const notice = [...active.values()].find((notice) => notice.toast === id)
  return !!notice && toastValid(notice)
}
function actionAvailable(event: CanvasNotification) {
  return (
    current() &&
    props.actionsAvailable &&
    (isNotice(event) ||
      (!!notificationTarget(event, props.resources) &&
        (!['attention', 'done'].includes(event.kind) ||
          notificationCurrent(event, props.resources))))
  )
}
function act(action: 'open' | 'go', event: CanvasNotification) {
  if (!actionAvailable(event)) return
  if (action === 'open') emit('open', event)
  else emit('go', event)
}
function title(event: CanvasNotification) {
  // A notice names what happened, as an agent's does: the Asset or the session, then the kind.
  if (event.kind === 'asset' || event.kind === 'session') {
    const kind = t(`notifications.${event.kind}`)
    return event.title ? `${event.title} · ${kind}` : kind
  }
  if (event.kind === 'failure')
    return t(
      event.failure === 'live' ? 'notifications.liveFailed' : 'notifications.recordingFailed',
    )
  const target = notificationTarget(event, props.resources)
  return target && (event.kind === 'attention' || event.kind === 'done')
    ? `${windowLabel(target.window, event.paneId)} · ${t(`notifications.${event.kind}`)}`
    : (event.title ?? '')
}
function description(event: CanvasNotification) {
  const target = notificationTarget(event, props.resources)
  return [
    target
      ? [target.runtime.name, target.space.name, target.pane?.name].filter(Boolean).join(' / ')
      : undefined,
    event.body,
  ]
    .filter(Boolean)
    .join('\n')
}
// Queued adds share one id until dismissal. A closing toast may leave the stack
// before Nuxt's delayed removal, so its id must never be reused.
let assetGeneration = 0
function showAsset(connectionId: string, options: Partial<Toast>) {
  const slot = `${toastPrefix}asset:${connectionId}:`
  const visible = toast.toasts.value.find((item) => item.open && String(item.id).startsWith(slot))
  if (visible) return toast.update(visible.id, options)
  toast.add({
    ...options,
    id: slot + assetGeneration,
    ui: { title: 'truncate', description: 'truncate' },
    'onUpdate:open': (open) => {
      if (!open) assetGeneration++
    },
  })
}

function show(event: CanvasNotification, focus?: PaneFocus) {
  // A quieted agent's status change is no interruption, but the notice keeps its place in history.
  if (agentNotice(event) && !agentAllowed(event)) return
  const important = event.kind === 'attention' || event.kind === 'done',
    key = notificationKey(event)
  const previous = active.get(key)
  if (
    important &&
    previous?.event.kind === event.kind &&
    (event.kind !== 'done' || sameCompletion(previous.event.completion, event.completion))
  )
    return
  if (event.kind === 'attention' && interacting(event)) {
    if (previous?.toast) toast.remove(previous.toast)
    active.set(key, { event, focus, dismissed: true })
    void deliverNotificationEffects(props.serverInstanceId, event, {
      title: '',
      body: '',
      url: '',
      quiet: true,
      valid: current,
    })
    return
  }
  const target = notificationTarget(event, props.resources)
  const heading = title(event),
    body = description(event)
  if (previous?.toast) toast.remove(previous.toast)
  const id = toastPrefix + event.id
  const notice: Notice = { event, focus, toast: id }
  if (important || event.origin === 'program') active.set(key, notice)
  const duration = focus ? 3000 : event.kind === 'attention' ? Infinity : important ? 15000 : 3500
  if (document.hasFocus() && !document.hidden) {
    const options: Partial<Toast> = {
      title: heading,
      description: focus ? undefined : body,
      color:
        event.kind === 'attention' || event.kind === 'failure'
          ? 'error'
          : event.kind === 'done'
            ? 'success'
            : 'neutral',
      class: `notice-${event.kind}${focus ? ' notice-focused' : ''}`,
      duration,
      // A notice that waits for the reader has no time to count down.
      progress: Number.isFinite(duration),
      type: important ? 'foreground' : 'background',
      actions:
        !focus && (target || isNotice(event))
          ? [
              {
                ...toastAction,
                label: t(isNotice(event) ? 'notifications.openNotice' : 'notifications.open'),
                get disabled() {
                  return !actionAvailable(event)
                },
                onClick: () => act('open', event),
              },
              ...(isNotice(event)
                ? []
                : [
                    {
                      ...toastAction,
                      label: t('notifications.go'),
                      get disabled() {
                        return !actionAvailable(event)
                      },
                      onClick: () => act('go', event),
                    },
                  ]),
            ]
          : [],
    }
    if (event.kind === 'asset') showAsset(event.connectionId, options)
    else toast.add({ id, ...options })
  }
  if (!important) return
  const url = new URL(location.href)
  url.hash = canvasHref({
    instance: props.instanceId,
    canvas: 'overview',
    view: 'paged',
    page: `${event.runtimeId}/${event.windowId}`,
  })
  void deliverNotificationEffects(props.serverInstanceId, event, {
    title: heading,
    body,
    url: url.href,
    suppressSystem: !!focus,
    valid: () => active.get(key) === notice && noticeValid(notice),
  })
}
function reconcile() {
  clearTimeout(timer)
  for (const [key, notice] of active) {
    if (!notificationStands(notice.event, props.resources)) {
      if (notice.toast) toast.remove(notice.toast)
      active.delete(key)
    } else if (!toastValid(notice)) {
      notice.dismissed = true
      if (notice.toast) toast.remove(notice.toast)
    }
  }
  const now = Date.now()
  for (const [key, item] of pending) {
    if (
      item.expires <= now ||
      (item.focus && !samePane(item.focus, props.focus)) ||
      (agentNotice(item.event) && !agentAllowed(item.event))
    ) {
      pending.delete(key)
      continue
    }
    const target = notificationTarget(item.event, props.resources)
    if (target && notificationCurrent(item.event, props.resources)) {
      // A tool boundary can look completed briefly. Wait for stable completion,
      // starting when live state matches, even if that state arrived late.
      if (item.notBefore === undefined) {
        item.notBefore = now + (item.event.kind === 'done' ? 1000 : 0)
        item.expires = now + 3000
      }
      if (now < item.notBefore) continue
      if (
        item.focus &&
        item.event.completion &&
        !sameCompletion(item.event.completion, props.focus?.painted)
      )
        continue
      pending.delete(key)
      show({ ...item.event, windowId: target.window.id, spaceId: target.space.id }, item.focus)
    } else if (item.notBefore !== undefined || !online(item.event.runtimeId)) pending.delete(key)
  }
  if (pending.size)
    timer = setTimeout(
      reconcile,
      Math.max(
        1,
        Math.min(
          ...[...pending.values()].map((item) =>
            item.notBefore !== undefined && item.notBefore > now
              ? Math.min(item.notBefore, item.expires)
              : item.expires,
          ),
        ) - now,
      ),
    )
}
function receive(value: unknown) {
  if (!current() || !isCanvasNotification(value)) return
  if (value.kind === 'asset' && !view.features.includes('assets')) return
  // A fact Canvas raised is shown whatever its window shows now; a pane's notice waits for it.
  if (!isNotice(value) && !online(value.runtimeId)) return
  if (value.kind === 'attention' || value.kind === 'done') {
    // A quieted agent is not pushed at all; the notice is history, not an interruption.
    if (agentNotice(value) && !agentAllowed(value)) return
    const now = Date.now()
    pending.set(notificationKey(value), {
      event: value,
      expires: now + 3000,
      ...(value.kind === 'done' && interacting(value) ? { focus: props.focus } : {}),
    })
    reconcile()
    if (pending.size) void props.refresh()
  } else show(value)
}
watch(
  [() => props.resources, () => props.focus],
  () => {
    syncFocus()
    reconcile()
  },
  { flush: 'sync' },
)

function updateBadge() {
  void updateNotificationBadge(owner, summary.value.count, document.hasFocus() && !document.hidden)
}
watch(() => summary.value.count, updateBadge, { immediate: true })
useEventListener(
  window,
  ['pointerdown', 'keydown'],
  (event) => {
    if (event.isTrusted && notificationSoundEnabled.value) void unlockNotificationSound()
  },
  // Before anything on the page: a terminal keeps the keys it takes to itself.
  { capture: true, passive: true },
)
useEventListener(window, ['focus', 'blur'], () => {
  refreshNotificationPermission()
  syncFocus()
  updateBadge()
  reconcile()
})
useEventListener(document, ['focusin', 'focusout', 'visibilitychange'], () => {
  syncFocus()
  reconcile()
})
useEventListener(window, 'storage', (event) => {
  if (isBadgeOwnerChange(event)) updateBadge()
})
useEventListener(window, 'pagehide', () => {
  pageActive = false
  clearTimeout(timer)
  pending.clear()
  releaseOwner()
  void syncNotificationFocus(props.serverInstanceId, owner, undefined, () => false)
  void updateNotificationBadge(owner, 0, false, true)
})
useEventListener(window, 'pageshow', () => {
  releaseOwner()
  releaseOwner = holdNotificationOwner(owner)
  pageActive = true
  syncFocus()
  updateBadge()
  reconcile()
})
if ('serviceWorker' in navigator)
  useEventListener(navigator.serviceWorker, 'message', (event: MessageEvent) => {
    const data = event.data
    if (
      data?.type !== 'canvas:notification-open' ||
      data.instance !== props.serverInstanceId ||
      typeof data.connectionId !== 'string' ||
      typeof data.runtimeId !== 'string' ||
      typeof data.windowId !== 'string'
    )
      return
    const notice: CanvasNotification = {
      id: '',
      kind: 'custom',
      title: '',
      connectionId: data.connectionId,
      runtimeId: data.runtimeId,
      windowId: data.windowId,
    }
    if (current() && notificationTarget(notice, props.resources)) emit('open', notice)
  })
onBeforeUnmount(() => {
  disposed = true
  clearTimeout(timer)
  pending.clear()
  for (const item of toast.toasts.value)
    if (String(item.id).startsWith(toastPrefix)) toast.remove(item.id)
  active.clear()
  if (icon) {
    icon.href = originalIcon
    icon.type = 'image/svg+xml'
  }
  void syncNotificationFocus(props.serverInstanceId, owner, undefined, () => false)
  void updateNotificationBadge(owner, 0, false, true)
  releaseOwner()
})
useWorkspaceStore().onNotification(receive)
// Nuxt UI publishes a queued toast a tick later; one whose notice was read meanwhile is dropped.
watch(
  toast.toasts,
  (items) => {
    const current = items.filter(
      (item) =>
        item.type !== 'foreground' ||
        !String(item.id).startsWith(toastPrefix) ||
        acceptsToast(item.id),
    )
    if (current.length !== items.length) toast.toasts.value = current
  },
  { flush: 'sync' },
)
</script>

<template><span hidden /></template>
