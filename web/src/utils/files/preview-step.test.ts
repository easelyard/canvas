import test from 'node:test'
import assert from 'node:assert/strict'
import {
  arrowControls,
  canStepAssetCard,
  previewDialogKey,
  previewPreparing,
  stepOffset,
  type StepKey,
} from './preview-step.ts'

const press = (key: string, extra: Partial<StepKey> = {}): StepKey => ({
  key,
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  defaultPrevented: false,
  isComposing: false,
  target: null,
  ...extra,
})
/** An element that is, or is inside, a control matching `inside`, and that scrolls `sideways`. */
const element = (inside: boolean, sideways = false): EventTarget => {
  const closest = (selector: string) => (inside && selector === arrowControls ? {} : null)
  return { closest, sideways } as unknown as EventTarget
}
const scrolls = (target: Element) => (target as unknown as { sideways: boolean }).sideways
const none = () => false

test('← and → step back and forth when nothing else takes them', () => {
  assert.equal(stepOffset(press('ArrowLeft'), scrolls, none), -1)
  assert.equal(stepOffset(press('ArrowRight'), scrolls, none), 1)
  assert.equal(stepOffset(press('ArrowRight', { target: element(false) }), scrolls, none), 1)
  assert.equal(stepOffset(press('ArrowUp'), scrolls, none), undefined)
  assert.equal(stepOffset(press('a'), scrolls, none), undefined)
})

test("a key with a modifier, already handled, or composing text is someone else's", () => {
  for (const extra of [
    { shiftKey: true },
    { altKey: true },
    { ctrlKey: true },
    { metaKey: true },
    { defaultPrevented: true },
    { isComposing: true },
  ])
    assert.equal(stepOffset(press('ArrowRight', extra), scrolls, none), undefined)
})

test('a field, player, menu or slider keeps its arrows, as do sideways scrolling and a selection', () => {
  assert.equal(stepOffset(press('ArrowRight', { target: element(true) }), scrolls, none), undefined)
  assert.equal(
    stepOffset(press('ArrowLeft', { target: element(false, true) }), scrolls, none),
    undefined,
  )
  assert.equal(
    stepOffset(press('ArrowLeft', { target: element(false) }), scrolls, () => true),
    undefined,
  )
  for (const selector of ['input', 'textarea', 'video', '[role="slider"]', '[role="menuitem"]'])
    assert.ok(arrowControls.split(', ').includes(selector), selector)
})

test('sibling steps share one preview dialog key while unrelated previews get a new key', () => {
  assert.equal(previewDialogKey(undefined), '')
  assert.equal(previewDialogKey({ id: 'a:1' }), 'a:1')
  assert.equal(previewDialogKey({ id: 'a:2', group: 'a:1' }), 'a:1')
  assert.notEqual(previewDialogKey({ id: 'b:1' }), previewDialogKey({ id: 'a:2', group: 'a:1' }))
})

test('fullscreen previews never shrink back into the preparing loading pill while stepping', () => {
  assert.equal(previewPreparing({ expanded: false, sizing: true, held: false }), true)
  assert.equal(previewPreparing({ expanded: false, sizing: true, held: true }), false)
  assert.equal(previewPreparing({ expanded: true, sizing: true, held: false }), false)
  assert.equal(previewPreparing({ expanded: false, sizing: false, held: false }), false)
})

test('an Asset card steps with arrows only when showing a multi-file item and holding focus or maximized', () => {
  const ready = {
    showingFile: true,
    siblings: 3,
    mobilePreview: false,
    editing: false,
    blocked: false,
    maximized: true,
    activeInside: false,
  }
  assert.equal(canStepAssetCard(ready), true)
  assert.equal(canStepAssetCard({ ...ready, maximized: false, activeInside: true }), true)
  assert.equal(canStepAssetCard({ ...ready, maximized: false, activeInside: false }), false)
  assert.equal(canStepAssetCard({ ...ready, showingFile: false }), false)
  assert.equal(canStepAssetCard({ ...ready, siblings: 1 }), false)
  assert.equal(canStepAssetCard({ ...ready, mobilePreview: true }), false)
  assert.equal(canStepAssetCard({ ...ready, editing: true }), false)
  assert.equal(canStepAssetCard({ ...ready, blocked: true }), false)
})
