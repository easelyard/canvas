import test from 'node:test'
import assert from 'node:assert/strict'
import { clipboardContent } from './clipboard-read.ts'

const item = (entries: Record<string, Blob>) => ({
  types: Object.keys(entries),
  getType: async (type: string) => entries[type]!,
})

test("a paste button reads text, the copied HTML that carries Canvas's formats, and images", async () => {
  const html = '<span data-canvas-clipboard="e30=">hello</span>'
  const image = new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' })
  const content = await clipboardContent([
    item({ 'text/plain': new Blob(['hello']), 'text/html': new Blob([html]) }),
    item({ 'image/png': image }),
  ])
  assert.equal(content.text, 'hello')
  assert.equal(content.html, html)
  assert.equal(content.files.length, 1)
  assert.equal(content.files[0]!.type, 'image/png')
  assert.equal(content.files[0]!.name, 'clipboard.png')
})

test('a clipboard without a readable format pastes nothing', async () => {
  assert.deepEqual(await clipboardContent([item({ 'application/rtf': new Blob(['{}']) })]), {
    files: [],
  })
  assert.deepEqual(await clipboardContent([]), { files: [] })
})
