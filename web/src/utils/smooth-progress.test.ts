import { test } from 'node:test'
import assert from 'node:assert/strict'
import { stepSmoothProgress } from './smooth-progress.ts'
import { scheduleWordmarkStrokes, spanProgress } from './brand-wordmark.ts'

test('critically damped smoother advances monotonically without overshoot and snaps cleanly at 1', () => {
  let state = { value: 0, velocity: 0 }
  for (let i = 0; i < 180; i++) {
    const prev = state.value
    state = stepSmoothProgress(state, 1, 1 / 60, 8.5)
    assert(state.value >= prev)
    assert(state.value <= 1)
  }
  assert.equal(state.value, 1)
  assert.equal(state.velocity, 0)
})

test('critically damped smoother respects maxSpeed to avoid bursty lurches', () => {
  let state = { value: 0, velocity: 0 }
  const maxSpeed = 0.75
  for (let i = 0; i < 120; i++) {
    const prev = state.value
    state = stepSmoothProgress(state, 1, 1 / 60, 4.5, maxSpeed)
    assert(state.velocity <= maxSpeed + 1e-12)
    assert(state.value - prev <= maxSpeed / 60 + 1e-12)
  }
  assert(state.value > 0.8 && state.value <= 1)
})

test('wordmark scheduler covers [0, 1] continuously with proportional arc spans', () => {
  const schedule = scheduleWordmarkStrokes({
    c: 32,
    'a1-stem': 24,
    'a1-bowl': 20,
    'n-stem': 16,
    'n-arch': 22,
    v: 30,
    'a2-stem': 24,
    'a2-bowl': 20,
    s: 36,
  })
  assert.equal(schedule.c!.start, 0)
  assert.equal(schedule.s!.end, 1)
  assert(schedule['a1-bowl']!.start > schedule['a1-stem']!.start)
  assert(schedule['a1-bowl']!.start < schedule['a1-stem']!.end)
  assert.equal(spanProgress(0, 0.2, 0.5), 0)
  assert(Math.abs(spanProgress(0.35, 0.2, 0.5) - 0.5) < 1e-12)
  assert.equal(spanProgress(1, 0.2, 0.5), 1)
})
