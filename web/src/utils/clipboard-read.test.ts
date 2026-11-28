import test from 'node:test'
import assert from 'node:assert/strict'
import { clipboardContent } from './clipboard-read.ts'
import { NOTE_CLIPBOARD_TYPE } from './notes/note-clipboard.ts'

const item = (entries: Record<string, Blob>) => ({
  types: Object.keys(entries),
  getType: async (type: string) => entries[type]!,
})

test("a paste button reads text, Canvas's note format and images, as a paste event carries them", async () => {
  const note = JSON.stringify({ parts: ['hello'] })
  const image = new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' })
  const content = await clipboardContent([
    item({
      'text/plain': new Blob(['hello']),
      [`web ${NOTE_CLIPBOARD_TYPE}`]: new Blob([note]),
      'text/html': new Blob(['<b>hello</b>']),
    }),
    item({ 'image/png': image }),
  ])
  assert.equal(content.text, 'hello')
  assert.equal(content.note, note)
  assert.equal(content.files.length, 1)
  assert.equal(content.files[0]!.type, 'image/png')
  assert.equal(content.files[0]!.name, 'clipboard.png')
})

test('a clipboard without a readable format pastes nothing', async () => {
  assert.deepEqual(await clipboardContent([item({ 'text/html': new Blob(['<p>x</p>']) })]), {
    files: [],
  })
  assert.deepEqual(await clipboardContent([]), { files: [] })
})
