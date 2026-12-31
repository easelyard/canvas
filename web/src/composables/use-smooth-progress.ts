import { onBeforeUnmount, ref, watch } from 'vue'
import { stepSmoothProgress, type SmoothProgressState } from '../utils/smooth-progress'

export interface SmoothProgressOptions {
  /** The ratio from 0 to 1 the bar heads for while work continues. */
  target: () => number
  /** True once the work is done; the bar then glides to 1 and `settled` becomes true. */
  done: () => boolean
  reducedMotion: () => boolean
  /** Holds the spring still, for example while an error is shown. */
  paused?: () => boolean
}

/**
 * Drives a progress bar with the startup splash's critically damped spring. Partial progress
 * eases toward `target`; finishing glides to 1 with a crisp floor instead of a long tail.
 * Reduced motion shows each target directly.
 */
export function useSmoothProgress(options: SmoothProgressOptions) {
  const ratio = ref(options.done() ? 1 : options.target())
  const settled = ref(false)
  let spring: SmoothProgressState = { value: ratio.value, velocity: 0 }
  let frame: number | undefined
  let lastFrameTime = 0
  let settling = false

  function stop() {
    if (frame !== undefined) cancelAnimationFrame(frame)
    frame = undefined
    lastFrameTime = 0
  }

  function settle() {
    if (settled.value || settling) return
    stop()
    if (options.reducedMotion()) {
      settled.value = true
      return
    }
    // One painted frame first, so the "done" styling can transition in.
    settling = true
    frame = requestAnimationFrame(() => {
      frame = undefined
      settling = false
      if (options.done()) settled.value = true
    })
  }

  function tick(now: number) {
    const dt = lastFrameTime ? (now - lastFrameTime) / 1000 : 1 / 60
    lastFrameTime = now
    const done = options.done()
    const target = done ? 1 : options.target()
    const next = stepSmoothProgress(
      spring,
      target,
      dt,
      done ? 6 : 5,
      done ? 1.15 : 0.85,
      done ? 0.35 : 0,
    )
    spring = next
    ratio.value = next.value
    if (done && next.value >= 1) return settle()
    if (next.value === target && next.velocity === 0) return stop()
    frame = requestAnimationFrame(tick)
  }

  function sync() {
    const done = options.done()
    const target = options.target()
    if (!done && (settled.value || target < ratio.value)) {
      // A new or restarted run starts from its own target, not the previous bar's last value.
      settled.value = false
      if (target < ratio.value) {
        ratio.value = target
        spring = { value: target, velocity: 0 }
        stop()
      }
    }
    if (options.reducedMotion()) {
      stop()
      const value = done ? 1 : options.target()
      ratio.value = value
      spring = { value, velocity: 0 }
      if (done) settle()
      return
    }
    if (options.paused?.()) return stop()
    if (done && ratio.value >= 1) return settle()
    if (frame === undefined) frame = requestAnimationFrame(tick)
  }

  watch(
    [options.target, options.done, () => options.paused?.() ?? false, options.reducedMotion],
    sync,
    { immediate: true },
  )

  onBeforeUnmount(stop)

  return { ratio, settled }
}
