export interface SmoothProgressState {
  value: number
  velocity: number
}

/**
 * Advances a critically damped 2nd-order spring (`zeta = 1`) toward `target`.
 * Guarantees monotonic progress, C1-continuous acceleration, zero overshoot, and
 * an optional deceleration floor (`minFinishSpeed`) to avoid long asymptotic tails at 100%.
 */
export function stepSmoothProgress(
  state: SmoothProgressState,
  target: number,
  dtSeconds: number,
  omega: number,
  maxSpeed = Infinity,
  minFinishSpeed = 0,
): SmoothProgressState {
  const dt = Math.max(0, Math.min(0.05, dtSeconds))
  const clampedTarget = Math.max(state.value, Math.min(1, target))
  const acc = omega * omega * (clampedTarget - state.value) - 2 * omega * state.velocity
  let velocity = state.velocity + acc * dt
  if (clampedTarget >= 1 && minFinishSpeed > 0 && acc < 0) {
    velocity = Math.max(velocity, Math.min(state.velocity, minFinishSpeed))
  }
  velocity = Math.max(0, Math.min(maxSpeed, velocity))
  const next = Math.max(state.value, Math.min(clampedTarget, state.value + velocity * dt))
  if (clampedTarget >= 1 && 1 - next < 0.002) return { value: 1, velocity: 0 }
  return { value: next, velocity: next === clampedTarget ? 0 : velocity }
}
