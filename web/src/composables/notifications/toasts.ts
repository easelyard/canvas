import { useI18n } from 'vue-i18n'
import { useToast, type Toast } from '@nuxt/ui/composables/useToast'
import type { CanvasNotification } from '../../../../shared/notification.ts'
import { apiRevision } from '../../api/api.ts'
import { useWorkspaceStore } from '../../stores/workspace.ts'
import { canvasHref } from '../../utils/canvas/canvas-location.ts'
import {
  doneToastDuration,
  isAgentStatus,
  isNotice,
  notificationCurrent,
  notificationTarget,
} from '../../utils/notifications/notification-model.ts'
import { windowLabel } from '../../utils/workspace/window-title.ts'
import { useCanvasScene } from '../canvas/scene/scene.ts'
import { activeInstance } from '../instances/instances.ts'
import { toastAction } from '../notify.ts'
import { guardToasts } from '../toast-guard.ts'
import { deliverNotificationEffects } from './effects.ts'
import { notificationDoneToast } from './notification-settings.ts'
import type { Notice } from './queue.ts'

const colors: Partial<Record<CanvasNotification['kind'], Toast['color']>> = {
  attention: 'error',
  failure: 'error',
  done: 'success',
}

/** Puts a notice before the reader: a toast on the page in front, a sound and a system notice. */
export function useNotificationToasts(serverInstanceId: string) {
  const { t } = useI18n()
  const toast = useToast()
  const workspace = useWorkspaceStore()
  const { reveal } = useCanvasScene()
  const prefix = `notification:${apiRevision.value}:${serverInstanceId}:`
  const toastId = (event: CanvasNotification) => prefix + event.id
  const target = (event: CanvasNotification) => notificationTarget(event, workspace.topology)

  function title(event: CanvasNotification) {
    // The Asset or the session, then what happened, as an agent's notice says it.
    if (event.kind === 'asset' || event.kind === 'session') {
      const kind = t(`notifications.${event.kind}`)
      return event.title ? `${event.title} · ${kind}` : kind
    }
    if (event.kind === 'failure')
      return t(
        event.failure === 'live' ? 'notifications.liveFailed' : 'notifications.recordingFailed',
      )
    const found = target(event)
    return found && isAgentStatus(event)
      ? `${windowLabel(found.window, event.paneId)} · ${t(`notifications.${event.kind}`)}`
      : (event.title ?? '')
  }
  function description(event: CanvasNotification) {
    const found = target(event)
    const place = found && [found.runtime.name, found.space.name, found.pane?.name]
    return [place?.filter(Boolean).join(' / '), event.body].filter(Boolean).join('\n')
  }

  function actions(event: CanvasNotification) {
    const available = () =>
      reveal.available.value &&
      (isNotice(event) ||
        (isAgentStatus(event) ? notificationCurrent(event, workspace.topology) : !!target(event)))
    const action = (label: string, run: (event: CanvasNotification) => Promise<void>) => ({
      ...toastAction,
      label: t(label),
      get disabled() {
        return !available()
      },
      onClick: () => {
        if (available()) void run(event)
      },
    })
    if (isNotice(event)) return [action('notifications.openNotice', reveal.openNotice)]
    if (!target(event)) return []
    return [
      action('notifications.open', reveal.openNotice),
      action('notifications.go', reveal.goToNotification),
    ]
  }

  function toastOptions({ event, readAt }: Notice, foreground: boolean): Partial<Toast> {
    const duration = readAt
      ? 3000
      : event.kind === 'attention'
        ? Infinity
        : event.kind === 'done'
          ? (doneToastDuration(notificationDoneToast.value, foreground) ?? 0)
          : 3500
    return {
      title: title(event),
      description: readAt ? undefined : description(event),
      color: colors[event.kind] ?? 'neutral',
      class: `notice-${event.kind}${readAt ? ' notice-focused' : ''}`,
      duration,
      // A notice that waits for the reader has no time to count down.
      progress: Number.isFinite(duration),
      type: isAgentStatus(event) ? 'foreground' : 'background',
      actions: readAt ? [] : actions(event),
    }
  }
  // Assets that arrive together share one toast per connection. Queued adds share its id until it
  // is dismissed; a closing toast may leave the stack before Nuxt's delayed removal, so its id is
  // never used again.
  let assetGeneration = 0
  function showAsset(connectionId: string, options: Partial<Toast>) {
    const slot = `${prefix}asset:${connectionId}:`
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

  function show(notice: Notice, valid: () => boolean) {
    const { event, readAt, attended } = notice
    const foreground = document.hasFocus() && !document.hidden
    const shown = event.kind !== 'done' || notificationDoneToast.value !== 'off'
    if (!attended && foreground && shown) {
      const options = toastOptions(notice, foreground)
      if (event.kind === 'asset') showAsset(event.connectionId, options)
      else toast.add({ ...options, id: toastId(event) })
    }
    if (!isAgentStatus(event)) return
    const url = new URL(location.href)
    url.hash = canvasHref({
      instance: activeInstance.value.id,
      canvas: 'overview',
      view: 'paged',
      page: event.terminalId,
    })
    void deliverNotificationEffects(serverInstanceId, event, {
      title: title(event),
      body: description(event),
      url: url.href,
      quiet: attended,
      suppressSystem: !!readAt,
      valid,
    })
  }

  return {
    show,
    remove: (event: CanvasNotification) => toast.remove(toastId(event)),
    /** An agent's toast stays while `accepts` its event; the others only have to be of this page. */
    guard(accepts: (eventId: string) => boolean) {
      guardToasts('notification', ({ id, type }) => {
        const own = String(id).startsWith(prefix)
        return own && (type !== 'foreground' || accepts(String(id).slice(prefix.length)))
      })
    },
  }
}
