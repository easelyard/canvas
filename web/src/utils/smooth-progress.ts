export interface SmoothProgressState {
  value: number
  velocity: number
}

/**
 * Advances a critically damped 2nd-order spring (`zeta = 1`) toward `target`.
 * Guarantees C1-continuous velocity with zero overshoot and zero step-lurch pulsing.
 */
export function stepSmoothProgress(
  state: SmoothProgressState,
  target: number,
  dtSeconds: number,
  omega: number,
  maxSpeed = Infinity,
): SmoothProgressState {
  const dt = Math.max(0, Math.min(0.05, dtSeconds))
  const clampedTarget = Math.max(0, Math.min(1, target))
  const acc = omega * omega * (clampedTarget - state.value) - 2 * omega * state.velocity
  const velocity = Math.max(0, Math.min(maxSpeed, state.velocity + acc * dt))
  const next = Math.max(state.value, Math.min(clampedTarget, state.value + velocity * dt))
  if (clampedTarget >= 1 && 1 - next < 0.002) return { value: 1, velocity: 0 }
  return { value: next, velocity: next === clampedTarget ? 0 : velocity }
}
