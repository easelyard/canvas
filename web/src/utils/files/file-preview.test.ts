import test from 'node:test'
import assert from 'node:assert/strict'
import { filePreview } from './file-preview.ts'
import { BinaryFileError, TransportStreamError, readTextPreview } from './text-preview.ts'

test('the browser selects native image, audio, video and PDF viewers from file metadata', () => {
  for (const extension of ['svg', 'bmp', 'ico', 'heic', 'heif', 'tiff', 'avif', 'webp'])
    assert.equal(
      filePreview({ filename: `image.${extension}`, mime: 'application/octet-stream' }),
      'image',
      extension,
    )
  for (const extension of ['mp3', 'wav', 'm4a', 'aac', 'ogg', 'opus', 'flac'])
    assert.equal(
      filePreview({ filename: `audio.${extension}`, mime: 'application/octet-stream' }),
      'audio',
      extension,
    )
  for (const extension of ['mp4', 'webm', 'mov', 'ogv'])
    assert.equal(
      filePreview({ filename: `video.${extension}`, mime: 'application/octet-stream' }),
      'video',
      extension,
    )
  assert.equal(filePreview({ filename: 'report.pdf' }), 'pdf')
  for (const extension of ['docx', 'xls', 'xlsx', 'PPTX'])
    assert.equal(filePreview({ filename: `report.${extension}` }), 'office')
  for (const extension of ['zip', 'doc', 'ppt', 'exe'])
    assert.equal(filePreview({ filename: `download.${extension}` }), 'file', extension)
  for (const filename of ['README', 'notes.md', 'page.html', 'data.json', 'script.js'])
    assert.equal(filePreview({ filename }), 'text', filename)
  // A terminal recording plays, whatever it was sent as.
  for (const file of [
    { filename: 'Build 2026-12-01 14.05.33.cast' },
    { filename: 'demo.CAST', mime: 'application/octet-stream' },
  ])
    assert.equal(filePreview(file), 'cast', file.filename)
})

test('TypeScript shares .ts and .mts with packetized video', async () => {
  const signal = new AbortController().signal
  for (const filename of ['main.ts', 'types.d.ts', 'module.MTS'])
    assert.equal(filePreview({ filename, mime: 'video/mp2t' }), 'text')
  const source = async () => new Response('Graph.render()')
  const code = await readTextPreview('/fixture', 14, signal, source, 'main.ts')
  assert.equal(code.text, 'Graph.render()')

  const packets = new Uint8Array(3 * 188)
  packets[0] = packets[188] = packets[376] = 0x47
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(packets.slice(0, 12))
      controller.enqueue(packets.slice(12))
      controller.close()
    },
  })
  const video = async () => new Response(body)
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
