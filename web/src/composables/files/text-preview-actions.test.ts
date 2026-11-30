import test from 'node:test'
import assert from 'node:assert/strict'
import { ref } from 'vue'
import { useTextPreviewActions } from './text-preview-actions.ts'

// The text tools come and go with Source/Rendered; the toggle stays where it is, last before the
// site preview, so switching never moves the button that was just pressed.
test('the Source/Rendered toggle keeps its place while the text tools come and go', () => {
  const view = {
    rendered: ref(true),
    wrap: ref(false),
    formatted: ref(false),
    highlighted: ref(true),
  }
  const slots = (filename: string) =>
    useTextPreviewActions(filename, view, { sourcePreview: true, preview() {} }).value.map(
      (item) => item.slot,
    )
  view.rendered.value = true
  const rendered = slots('page.html')
  view.rendered.value = false
  const source = slots('page.html')
  assert.deepEqual(rendered, ['source', 'site'])
  assert.deepEqual(source.slice(-2), ['source', 'site'], 'the toggle ends the text tools')
  assert(source.length > rendered.length, 'the source view adds its tools before the toggle')
  view.rendered.value = true
  assert.deepEqual(slots('README.md'), ['source', 'site'])
  view.rendered.value = false
  assert.equal(slots('README.md').at(-2), 'source')
  // Plain text has no toggle: only its tools.
  assert(!slots('notes.txt').includes('source'))
})
