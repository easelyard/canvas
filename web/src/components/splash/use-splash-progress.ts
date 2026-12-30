import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { appResources } from '../../composables/app-resources'
import { stepSmoothProgress } from '../../utils/smooth-progress'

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
  const ratio = ref(appResources.ready.value ? 1 : rawRatio.value)
  let velocity = 0
  let rafId: number | undefined
  let lastFrameTime = 0
  let readyTimer: ReturnType<typeof setTimeout> | undefined

  function stopLoop() {
    if (rafId !== undefined) {
      cancelAnimationFrame(rafId)
      rafId = undefined
    }
    lastFrameTime = 0
  }

  function finish() {
    stopLoop()
    if (stage.value !== 'loading') return
    ratio.value = 1
    if (reducedMotion) {
      stage.value = 'done'
      return
    }
    stage.value = 'ready'
    readyTimer = setTimeout(() => {
      stage.value = 'done'
    }, 280)
  }

  function tick(now: number) {
    const dt = lastFrameTime ? (now - lastFrameTime) / 1000 : 1 / 60
    lastFrameTime = now
    const ready = appResources.ready.value
    const next = stepSmoothProgress(
      { value: ratio.value, velocity },
      ready ? 1 : rawRatio.value,
      dt,
      ready ? 6 : 5,
      ready ? 1.15 : 0.85,
      ready ? 0.35 : 0,
    )
    ratio.value = next.value
    velocity = next.velocity
    if (ready && ratio.value >= 1) {
      finish()
      return
    }
    rafId = requestAnimationFrame(tick)
  }

  watch(
    [() => appResources.ready.value, () => appResources.error.value],
    ([ready, error]) => {
      clearTimeout(readyTimer)
      if (error) {
        stopLoop()
        stage.value = 'loading'
        return
      }
      if (stage.value === 'done') return
      if (reducedMotion) {
        ratio.value = rawRatio.value
        if (ready) stage.value = 'done'
        return
      }
      if (rafId === undefined) rafId = requestAnimationFrame(tick)
    },
    { immediate: true },
  )

  onBeforeUnmount(() => {
    stopLoop()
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
