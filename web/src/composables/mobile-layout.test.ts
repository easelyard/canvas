import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isMobileLayout, touchViewport } from './mobile-layout.ts'

const touch = { coarsePointer: true, noHover: true, touchPoints: 5 }
const fine = { coarsePointer: false, noHover: false, touchPoints: 5 }

test('without device hints, only a coarse hoverless touch pointer takes the touch layout', () => {
  assert.equal(isMobileLayout(touch), true)
  assert.equal(isMobileLayout({ ...touch, coarsePointer: false }), false)
  assert.equal(isMobileLayout({ ...touch, noHover: false }), false)
  assert.equal(isMobileLayout({ ...touch, touchPoints: 0 }), false)
})

test('an explicit input mode overrides what the device says', () => {
  assert.equal(isMobileLayout(touch, 'keyboard'), false)
  assert.equal(isMobileLayout({ ...fine, touchPoints: 0 }, 'touch'), true)
})

test('phones and tablets keep the touch layout with a mouse attached; desktops never take it', () => {
  const mac = { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15)', platform: 'MacIntel' }
  for (const device of [
    { userAgent: 'Mozilla/5.0 (Linux; Android 10; K) Chrome/152.0.0.0 Mobile Safari/537.36' },
    { userAgent: 'Mozilla/5.0 (Linux; Android 14) Chrome/152.0.0.0 Safari/537.36' },
    { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)' },
    { userAgent: 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X)' },
    // An iPad asking for desktop sites calls itself a Mac.
    mac,
    { userAgentData: { mobile: true, platform: '' } },
    { userAgentData: { mobile: false, platform: 'Android' } },
  ]) {
    assert.equal(isMobileLayout({ ...fine, ...device }), true, JSON.stringify(device))
    assert.equal(isMobileLayout({ ...fine, ...device, touchPoints: 0 }), false)
  }
  for (const device of [
    { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', platform: 'Win32' },
    { userAgent: 'Mozilla/5.0 (X11; Linux x86_64)', platform: 'Linux x86_64' },
    { ...mac, userAgentData: { mobile: false, platform: 'macOS' } },
  ])
    assert.equal(isMobileLayout({ ...fine, ...device }), false, JSON.stringify(device))
})

test('touch navigation pans in screen pixels and pinches around the moving two-finger midpoint', () => {
  const view = { x: 20, y: -30, zoom: 0.5 }
  const limits = { min: 0.08, max: 2 }
  assert.deepEqual(touchViewport(view, { x: 100, y: 120 }, { x: 130, y: 145 }, 0, 0, limits), {
    x: 50,
    y: -5,
    zoom: 0.5,
  })
  const zoomed = touchViewport(view, { x: 100, y: 120 }, { x: 110, y: 140 }, 80, 160, limits)
  assert.deepEqual(zoomed, { x: -50, y: -160, zoom: 1 })
  assert.equal((110 - zoomed.x) / zoomed.zoom, (100 - view.x) / view.zoom)
  assert.equal((140 - zoomed.y) / zoomed.zoom, (120 - view.y) / view.zoom)
  assert.equal(touchViewport(view, { x: 0, y: 0 }, { x: 0, y: 0 }, 1, 1000, limits).zoom, 2)
})
