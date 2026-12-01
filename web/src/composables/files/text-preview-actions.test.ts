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

// A page of a site this browser previews toggles the site in place, with the same slot and place as
// the original-directory preview, which a file read from a connection keeps.
test('a page of a site toggles the site in place, and the text tools go while it shows', () => {
  const view = {
    rendered: ref(true),
    wrap: ref(false),
    formatted: ref(false),
    highlighted: ref(true),
  }
  const shown = ref(false)
  let toggled = 0
  const actions = useTextPreviewActions('index.html', view, {
    preview() {},
    site: () => shown.value,
    toggleSite: () => toggled++,
  })
  const item = actions.value.at(-1)!
  assert.deepEqual(
    actions.value.map((action) => action.slot),
    ['source', 'site'],
  )
  assert.equal(item.icon, 'i-lucide-globe')
  assert.equal(item.checked, false)
  item.onUpdateChecked?.(true)
  assert.equal(toggled, 1)
  shown.value = true
  assert.deepEqual(
    actions.value.map((action) => action.slot),
    ['site'],
  )
  assert.equal(actions.value[0]!.checked, true)
  const original = useTextPreviewActions('index.html', view, {
    sourcePreview: true,
    preview() {},
    site: true,
  })
  assert.equal(original.value.at(-1)!.icon, 'i-lucide-square-arrow-out-up-right')
})
