import { test } from 'node:test'
import assert from 'node:assert/strict'
import { stepSmoothProgress } from './smooth-progress.ts'
import {
  CANVAS_WORDMARK_LETTERS,
  CANVAS_WORDMARK_SCHEDULE,
  measureSvgPathLength,
  scheduleWordmarkStrokes,
  spanProgress,
} from './brand-wordmark.ts'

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

test('critically damped smoother respects maxSpeed and never brakes on regressed target', () => {
  let state = { value: 0, velocity: 0 }
  const maxSpeed = 0.75
  for (let i = 0; i < 60; i++) {
    const prev = state.value
    state = stepSmoothProgress(state, 1, 1 / 60, 4.5, maxSpeed)
    assert(state.velocity <= maxSpeed + 1e-12)
    assert(state.value - prev <= maxSpeed / 60 + 1e-12)
  }
  const before = state.value
  const afterRegress = stepSmoothProgress(state, before - 0.2, 1 / 60, 4.5, maxSpeed)
  assert.equal(afterRegress.value, before)
})

test('minFinishSpeed avoids a long asymptotic tail while preserving smooth finish', () => {
  let state = { value: 0.9, velocity: 0.6 }
  let frames = 0
  while (state.value < 1 && frames < 60) {
    state = stepSmoothProgress(state, 1, 1 / 60, 6, 1.15, 0.35)
    frames++
  }
  assert.equal(state.value, 1)
  assert(frames <= 25, `expected crisp finish within 25 frames, took ${frames}`)
})

test('static wordmark schedule covers [0, 1] continuously with accurate measured arc lengths', () => {
  assert.equal(CANVAS_WORDMARK_SCHEDULE.c!.start, 0)
  assert.equal(CANVAS_WORDMARK_SCHEDULE.s!.end, 1)
  assert(Math.abs(measureSvgPathLength('M0 0 L3 4') - 5) < 1e-9)
  for (const letter of CANVAS_WORDMARK_LETTERS) {
    for (const stroke of letter.strokes) {
      const item = CANVAS_WORDMARK_SCHEDULE[stroke.id]
      assert(item, `missing schedule entry for ${stroke.id}`)
      assert(item.length > 10, `unexpectedly short length for ${stroke.id}: ${item.length}`)
      assert(item.start >= 0 && item.end <= 1 && item.end > item.start)
    }
  }
  const custom = scheduleWordmarkStrokes({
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
  assert(custom['a1-bowl']!.start > custom['a1-stem']!.start)
  assert(custom['a1-bowl']!.start < custom['a1-stem']!.end)
  assert.equal(spanProgress(0, 0.2, 0.5), 0)
  assert(Math.abs(spanProgress(0.35, 0.2, 0.5) - 0.5) < 1e-12)
  assert.equal(spanProgress(1, 0.2, 0.5), 1)
})
