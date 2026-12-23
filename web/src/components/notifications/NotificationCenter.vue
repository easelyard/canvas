<script setup lang="ts">
import { useEventListener } from '@vueuse/core'
import type { CanvasNotification } from '../../../../shared/notification'
import { apiContext, isCurrentApi } from '../../api/api'
import { useCanvasScene } from '../../composables/canvas/scene/scene'
import {
  notificationSoundEnabled,
  refreshNotificationPermission,
  unlockNotificationSound,
} from '../../composables/notifications/notification-settings'
import { usePagePresence } from '../../composables/notifications/page-presence'
import { useNotificationQueue } from '../../composables/notifications/queue'
import { useStatusFavicon } from '../../composables/notifications/status-favicon'
import { useNotificationToasts } from '../../composables/notifications/toasts'
import { terminalReadFocus } from '../../composables/terminal/terminal-read-focus'
import { useDnd } from '../../composables/workspace/dnd'
import {
  attentionCount,
  faviconStatus,
  isAgentStatus,
  notificationTarget,
} from '../../utils/notifications/notification-model'
import { agentNotificationAllowed } from '../../utils/workspace/dnd'

// Everything this page tells of what happens on one server: toasts, sounds, system notifications,
// the tab's icon and the app badge. It lives as long as the server's state does.
const { workspace, view, reveal } = useCanvasScene()
const serverInstanceId = workspace.state!.instanceId
const context = apiContext()
const dnd = useDnd()
const topology = () => workspace.topology
const focus = () => terminalReadFocus.value

/** A quieted terminal interrupts nothing; one awake canvas showing it is enough to push. */
function muted(terminalId: string) {
  return !agentNotificationAllowed({
    windowMuted: dnd.windowMuted(terminalId),
    canvases: workspace.windowCanvases(terminalId).map((canvas) => canvas.id),
    canvasMuted: dnd.canvasMuted,
  })
}
function allowed(event: CanvasNotification) {
  if (event.kind === 'asset') return view.features.includes('assets')
  return !isAgentStatus(event) || !event.terminalId || !muted(event.terminalId)
}

useStatusFavicon(() => faviconStatus(topology(), muted))
const { active } = usePagePresence(serverInstanceId, focus, () => attentionCount(topology(), muted))
const { show, remove, guard } = useNotificationToasts(serverInstanceId)
const { receive, accepts } = useNotificationQueue({
  topology,
  focus,
  active: () => active.value && isCurrentApi(context),
  allowed,
  show,
  remove,
})
guard(accepts)
workspace.onNotification((event) => {
  if (receive(event)) void workspace.refresh(true)
})

useEventListener(window, ['focus', 'blur'], refreshNotificationPermission)
useEventListener(
  window,
  ['pointerdown', 'keydown'],
  (event) => {
    if (event.isTrusted && notificationSoundEnabled.value) void unlockNotificationSound()
  },
  // Before anything on the page: a terminal keeps the keys it takes to itself.
  { capture: true, passive: true },
)
// A system notification was clicked; the worker names the window it was about. Without a secure
// context there is no worker.
useEventListener(navigator.serviceWorker, 'message', ({ data }: MessageEvent) => {
  if (data?.type !== 'canvas:notification-open' || data.serverInstanceId !== serverInstanceId)
    return
  const { connectionId, runtimeId, terminalId } = data
  const event: CanvasNotification = { id: '', kind: 'custom', connectionId, runtimeId, terminalId }
  if (notificationTarget(event, topology())) void reveal.openNotice(event)
})
</script>

<template><span hidden /></template>
