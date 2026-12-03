import assert from 'node:assert/strict'
import { test } from 'node:test'
import { blobUrl, mediaPath } from './blob-url.ts'

const hash = 'a'.repeat(64)

test('media tickets cover every stored-content URL a browser builds', () => {
  for (const filename of ['pixel.png', 'résumé final.pdf', 'a#b?.mp4', '100%.txt'])
    assert.match(blobUrl({ hash, filename }), mediaPath, filename)
  assert.match('/api/backgrounds/working-set', mediaPath)
  assert.match('/api/downloads/ticket_1-x', mediaPath)
  assert.match('/api/assets/cva_7k3q9m2xfdab/archive', mediaPath)
})

test('media tickets refuse other paths', () => {
  for (const path of [
    '/api/files/legacy',
    `/api/blobs/${hash}`,
    `/api/blobs/${'A'.repeat(64)}/x.png`,
    `/api/blobs/${hash}/a/b.png`,
    `/api/blobs/${hash}/x.png?download=1`,
    '/api/assets/x/archive',
  ])
    assert.doesNotMatch(path, mediaPath, path)
})
