import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

// One decision per dialog: a segmented control that cannot fit its room becomes a drop-down.
// Inside a settings row the room is the control's own column, after the label; anywhere else the
// control stands on a line of its own, so its parent's width is the room. Both measurements live
// in the control, and this test keeps them from drifting apart or being dropped.
const control = readFileSync(
  fileURLToPath(new URL('./SegmentedControl.vue', import.meta.url)),
  'utf8',
)

test('a settings row keeps subtracting its label and gap from the room', () => {
  assert.match(control, /\[data-slot=["']label["']\][\s\S]{0,40}scrollWidth/u)
  assert.match(control, /natural <= field\.clientWidth - label - gap \+ 0\.5/u)
})

test('a control outside a settings row is measured against its parent width', () => {
  assert.match(control, /const line = computed\(\(\) => \(row\.value \? undefined :/u)
  assert.match(control, /root\.value\?\.parentElement/u)
  assert.match(control, /natural <= width \+ 0\.5/u)
})

test('the room is watched so a resize alone re-decides', () => {
  assert.match(control, /\[row\.value, line\.value, measure\.value\]/u)
})
