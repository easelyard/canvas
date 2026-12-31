import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { appResources } from '../../composables/app-resources'
import { useSmoothProgress } from '../../composables/use-smooth-progress'

export type SplashStage = 'loading' | 'ready' | 'done'

/**
 * Drives the cold-startup splash progress spring and brief "Ready" settle.
 * Warm visits that mount already ready start in `'done'` and skip the splash.
 */
export function useSplashProgress() {
  const reducedMotion =
    typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches

  const rawRatio = computed(() =>
    appResources.totalBytes.value > 0
      ? Math.min(1, appResources.loadedBytes.value / appResources.totalBytes.value)
      : appResources.ready.value
        ? 1
        : 0,
  )

  const stage = ref<SplashStage>(appResources.ready.value ? 'done' : 'loading')
  let readyTimer: ReturnType<typeof setTimeout> | undefined

  const { ratio, settled } = useSmoothProgress({
    target: () => rawRatio.value,
    done: () => appResources.ready.value,
    reducedMotion: () => reducedMotion,
    paused: () => Boolean(appResources.error.value) || stage.value === 'done',
  })

  watch(settled, (done) => {
    if (!done || stage.value !== 'loading') return
    if (reducedMotion) {
      stage.value = 'done'
      return
    }
    stage.value = 'ready'
    readyTimer = setTimeout(() => {
      stage.value = 'done'
    }, 280)
  })

  onBeforeUnmount(() => {
    clearTimeout(readyTimer)
  })

  const showing = computed(() => Boolean(appResources.error.value) || stage.value !== 'done')
  const animating = computed(() => showing.value && !appResources.error.value && !reducedMotion)

  return {
    stage,
    ratio,
    showing,
    animating,
    reducedMotion,
  }
}
