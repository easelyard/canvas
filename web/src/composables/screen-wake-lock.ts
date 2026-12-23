import { useDocumentVisibility, useLocalStorage } from '@vueuse/core'
import { computed, ref, watch, type Ref } from 'vue'
import { t } from '../plugins/i18n.ts'

export const keepScreenAwake = useLocalStorage('canvas:display:keep-awake', false)
export const screenWakeLockState = ref<'off' | 'pending' | 'active' | 'released' | 'denied'>('off')
export const screenWakeLockUnavailable = computed(() =>
  typeof window === 'undefined' || !window.isSecureContext
    ? t('common.httpsRequired')
    : typeof navigator.wakeLock?.request !== 'function'
      ? t('common.unsupportedBrowser')
      : '',
)

const attempt = ref(0)
export function retryScreenWakeLock() {
  if (screenWakeLockState.value === 'released' || screenWakeLockState.value === 'denied')
    attempt.value++
}

export function useScreenWakeLock(authenticated: Ref<boolean>) {
  const visibility = useDocumentVisibility()
  const active = computed(
    () =>
      authenticated.value &&
      keepScreenAwake.value &&
      !screenWakeLockUnavailable.value &&
      visibility.value === 'visible',
  )
  watch(
    [active, attempt],
    async ([active], _, onCleanup) => {
      if (!active) return
      let current = true
      let lock: WakeLockSentinel | undefined
      onCleanup(() => {
        current = false
        screenWakeLockState.value = 'off'
        void lock?.release().catch(() => {})
      })
      screenWakeLockState.value = 'pending'
      try {
        lock = await navigator.wakeLock.request('screen')
        // A request cannot be cancelled, so a lock that comes too late is given back.
        if (!current) return await lock.release()
        lock.addEventListener('release', () => {
          if (current) screenWakeLockState.value = 'released'
        })
        screenWakeLockState.value = lock.released ? 'released' : 'active'
      } catch {
        if (current) screenWakeLockState.value = 'denied'
      }
    },
    { immediate: true },
  )
}
