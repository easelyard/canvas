import test from 'node:test'
import assert from 'node:assert/strict'
import { clipboardContent, readClipboard } from './clipboard-read.ts'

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

test('a paste button reads the clipboard of the window it is given', async (t) => {
  const sets: Array<[string, string]> = []
  const added: unknown[] = []
  class Transfer {
    readonly items = { add: (file: unknown) => added.push(file) }
    setData(type: string, value: string) {
      sets.push([type, value])
    }
  }
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'DataTransfer')
  Object.defineProperty(globalThis, 'DataTransfer', { configurable: true, value: Transfer })
  t.after(() =>
    previous
      ? Object.defineProperty(globalThis, 'DataTransfer', previous)
      : Reflect.deleteProperty(globalThis, 'DataTransfer'),
  )
  const image = new Blob([new Uint8Array([1])], { type: 'image/png' })
  const clipboard = {
    read: async () => [item({ 'text/plain': new Blob(['detached']), 'image/png': image })],
  }
  const data = (await readClipboard(clipboard as unknown as Clipboard)) as unknown as {
    sets: unknown
  }
  assert.deepEqual(sets, [['text/plain', 'detached']])
  assert.equal(added.length, 1)
  assert.equal(data instanceof Transfer, true)
})
