import test from 'node:test'
import assert from 'node:assert/strict'
import { clipboardFormat, clipboardHtml } from './clipboard-formats.ts'

const transfer = (entries: Record<string, string>) => ({
  types: Object.keys(entries),
  getData: (type: string) => entries[type] ?? '',
})

test("Canvas's formats survive as copied HTML, which every system clipboard keeps", () => {
  const formats = { 'application/x-canvas-note': JSON.stringify({ parts: ['中文 <b> & "x"'] }) }
  const html = clipboardHtml('line one\nline <two> & "three"', formats)
  assert.match(
    html,
    /^<span data-canvas-clipboard="[A-Za-z0-9+/=]+">line one<br>line &lt;two&gt; &amp; &quot;three&quot;<\/span>$/u,
  )
  // As browsers hand it back: wrapped in a fragment, beside the plain text.
  const pasted = transfer({
    'text/plain': 'line one',
    'text/html': `<meta charset="utf-8"><!--StartFragment-->${html}<!--EndFragment-->`,
  })
  assert.equal(
    clipboardFormat(pasted, 'application/x-canvas-note'),
    formats['application/x-canvas-note'],
  )
  assert.equal(clipboardFormat(pasted, 'application/x-canvas-asset'), undefined)
})

test('a drop keeps its own type first; foreign or damaged HTML carries nothing', () => {
  assert.equal(
    clipboardFormat(
      transfer({ 'application/x-canvas-asset': 'own' }),
      'application/x-canvas-asset',
    ),
    'own',
  )
  assert.equal(
    clipboardFormat(
      transfer({ 'text/html': '<p>Pasted from a web page</p>' }),
      'application/x-canvas-note',
    ),
    undefined,
  )
  assert.equal(
    clipboardFormat(
      transfer({ 'text/html': '<span data-canvas-clipboard="!!!">x</span>' }),
      'application/x-canvas-note',
    ),
    undefined,
  )
  assert.equal(
    clipboardFormat(
      transfer({ 'text/html': '<span data-canvas-clipboard="bm90IGpzb24=">x</span>' }),
      'application/x-canvas-note',
    ),
    undefined,
  )
  assert.equal(clipboardFormat(null, 'application/x-canvas-note'), undefined)
})
