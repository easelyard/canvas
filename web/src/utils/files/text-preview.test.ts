import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  BinaryFileError,
  readTextPreview,
  textPreviewLimit,
  TransportStreamError,
} from './text-preview.ts'

test('text preview decodes split UTF-8 literally without interpreting markup', async () => {
  const content = new TextEncoder().encode('中文 <b>literal</b>\n')
  let index = 0
  const request = async () =>
    new Response(
      new ReadableStream({
        pull(controller) {
          if (index < content.length) controller.enqueue(content.slice(index, ++index))
          else controller.close()
        },
      }),
    )
  const result = await readTextPreview(
    '/fixture',
    content.length,
    new AbortController().signal,
    request,
  )
  assert.deepEqual(result, { text: '中文 <b>literal</b>\n', truncated: false })
})

test('text preview cancels its response after a bounded prefix and drops an incomplete final codepoint', async () => {
  let cancelled = false
  const prefix = new TextEncoder().encode('a'.repeat(textPreviewLimit - 1) + '中' + 'unread')
  const request = async () =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(prefix)
        },
        cancel() {
          cancelled = true
        },
      }),
    )
  const result = await readTextPreview(
    '/fixture',
    prefix.length,
    new AbortController().signal,
    request,
  )
  assert.equal(result.truncated, true)
  assert.equal(result.text, 'a'.repeat(textPreviewLimit - 1))
  assert.equal(cancelled, true, 'preview does not continue downloading a large file')
})

test('text preview reports a failed response instead of showing it as the file', async () => {
  const signal = new AbortController().signal
  const expired = async () => new Response('{"error":"Download expired"}', { status: 404 })
  await assert.rejects(readTextPreview('/fixture', 0, signal, expired))
})

test('a .ts file is TypeScript or packetized video by its bytes', async () => {
  const signal = new AbortController().signal
  const source = async () => new Response('Graph.render()')
  const code = await readTextPreview('/fixture', 14, signal, source, 'main.ts')
  assert.equal(code.text, 'Graph.render()')

  const packets = new Uint8Array(3 * 188)
  packets[0] = packets[188] = packets[376] = 0x47
  const video = async () =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(packets.slice(0, 12))
          controller.enqueue(packets.slice(12))
          controller.close()
        },
      }),
    )
  await assert.rejects(
    readTextPreview('/fixture', packets.length, signal, video, 'clip.ts'),
    TransportStreamError,
  )
})

test('text probing rejects binary data in the browser and always releases its stream', async () => {
  for (const data of [new Uint8Array([0, 1, 2]), new Uint8Array([255, 254, 0])]) {
    let cancelled = false
    const request = async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(data)
          },
          cancel() {
            cancelled = true
          },
        }),
      )
    await assert.rejects(
      readTextPreview('/fixture', data.length, new AbortController().signal, request),
      BinaryFileError,
    )
    assert(cancelled)
  }
})

test('a connection that breaks during a text is reported as such, not as a binary file', async () => {
  const broken = new TypeError('network error')
  let pulls = 0
  const request = async () =>
    new Response(
      new ReadableStream({
        pull(controller) {
          if (pulls++) controller.error(broken)
          else controller.enqueue(new TextEncoder().encode('first lines\n'))
        },
      }),
    )
  await assert.rejects(
    readTextPreview('/fixture', 100, new AbortController().signal, request),
    (error) => error === broken,
  )
})
