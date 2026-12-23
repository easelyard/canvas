import { onScopeDispose, readonly, ref, watch } from 'vue'
import { useEventListener } from '@vueuse/core'
import { uuid } from '../../api/api.ts'
import type { PaneFocus } from '../../utils/workspace/completion-focus.ts'
import {
  holdNotificationOwner,
  isBadgeOwnerChange,
  releaseNotificationBadge,
  syncNotificationFocus,
  updateNotificationBadge,
} from './effects.ts'

/**
 * This page as the browser's other pages know it: which pane is read here, so that none of them
 * announces it, and which page counts the app badge. A page put away gives both up; `active` says
 * whether it is here.
 */
export function usePagePresence(
  serverInstanceId: string,
  focus: () => PaneFocus | undefined,
  count: () => number,
) {
  const owner = uuid()
  const active = ref(false)
  let release = () => {}

  function syncFocus() {
    void syncNotificationFocus(serverInstanceId, owner, focus(), () => active.value)
  }
  function syncBadge() {
    void updateNotificationBadge(owner, count(), document.hasFocus() && !document.hidden)
  }
  function sync() {
    syncFocus()
    syncBadge()
  }
  function enter() {
    if (active.value) return
    active.value = true
    release = holdNotificationOwner(owner)
    sync()
  }
  function leave() {
    active.value = false
    syncFocus()
    void releaseNotificationBadge(owner)
    release()
  }

  enter()
  onScopeDispose(leave)
  watch(focus, syncFocus)
  watch(count, syncBadge)
  useEventListener(window, 'pageshow', enter)
  useEventListener(window, 'pagehide', leave)
  useEventListener(window, ['focus', 'blur'], sync)
  useEventListener(document, 'visibilitychange', sync)
  useEventListener(window, 'storage', (event) => {
    if (isBadgeOwnerChange(event)) syncBadge()
  })
  return { active: readonly(active) }
}
