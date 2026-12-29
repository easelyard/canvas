import test from 'node:test'
import assert from 'node:assert/strict'
import { filePreview } from './file-preview.ts'

test('a file opens in the viewer its name asks for, whatever type it was sent as', () => {
  for (const [viewer, filenames] of Object.entries({
    image: ['icon.svg', 'photo.heic', 'photo.avif'],
    audio: ['song.mp3', 'song.opus', 'song.flac'],
    video: ['clip.mp4', 'clip.mov', 'clip.ogv'],
    pdf: ['report.pdf'],
    office: ['report.docx', 'report.doc', 'report.xls', 'report.xlsx', 'report.ppt', 'report.PPTX'],
    file: ['archive.zip', 'setup.exe'],
    text: ['README', 'notes.md', 'page.html', 'data.json', 'script.js'],
    cast: ['Build 2026-12-01 14.05.33.cast', 'demo.CAST'],
  }))
    for (const filename of filenames)
      assert.equal(filePreview({ filename, mime: 'application/octet-stream' }), viewer, filename)
})

test('TypeScript sources open as text although their extension is registered as video', () => {
  for (const filename of ['main.ts', 'types.d.ts', 'module.MTS'])
    assert.equal(filePreview({ filename, mime: 'video/mp2t' }), 'text', filename)
})
