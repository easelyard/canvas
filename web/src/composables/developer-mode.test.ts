import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  developerMode,
  viewportFit,
  interactiveWidget,
  initializeViewportPolicy,
  viewportPolicy,
  viewportReloadRequired,
} from './developer-mode.ts'

test('viewport policy applies once at startup; later edits only ask for a reload', (t) => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'document')
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'document', original)
    else Reflect.deleteProperty(globalThis, 'document')
  })
  const meta = { content: '' },
    root = { dataset: {} as Record<string, string> }
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: { querySelector: () => meta, documentElement: root },
  })
  developerMode.value = true
  viewportFit.value = 'contain'
  interactiveWidget.value = 'overlays-content'
  initializeViewportPolicy()
  const applied = meta.content
  assert.match(applied, /viewport-fit=contain, interactive-widget=overlays-content$/u)
  assert.equal(viewportReloadRequired.value, false)

  viewportFit.value = 'cover'
  interactiveWidget.value = 'resizes-visual'
  initializeViewportPolicy()
  assert.equal(meta.content, applied)
  assert.equal(root.dataset.interactiveWidget, 'overlays-content')
  assert.deepEqual(viewportPolicy.value, {
    viewportFit: 'contain',
    interactiveWidget: 'overlays-content',
  })
  assert.equal(viewportReloadRequired.value, true)

  viewportFit.value = 'contain'
  interactiveWidget.value = 'overlays-content'
  assert.equal(viewportReloadRequired.value, false, 'reverting the edits needs no reload')
  developerMode.value = false
  assert.equal(viewportReloadRequired.value, true, 'leaving developer mode restores the defaults')
})
