import test from 'node:test'
import assert from 'node:assert/strict'
import { strToU8, zipSync } from 'fflate'
import { siteResponse } from './site.ts'
import type { SitePreviewManifest } from '../shared/site-preview.ts'

// A site as the worker holds one: a manifest Canvas sent, and the ZIP it came in.
const zip = zipSync({
  'site/index.html': strToU8('<h1>hi</h1>'),
  'site/docs/a.md': strToU8('# a'),
  'site/docs/b.txt': strToU8('b'),
})
const manifest: SitePreviewManifest = {
  version: 'v1',
  title: 'Site',
  kind: 'files',
  root: 'site',
  entry: '/index.html',
  total: zip.length,
  complete: true,
  files: [
    { path: 'index.html', entry: 'site/index.html', size: 11 },
    { path: 'docs/a.md', entry: 'site/docs/a.md', size: 3 },
    { path: 'docs/b.txt', entry: 'site/docs/b.txt', size: 1 },
  ],
}
const data = { manifest, zip }
const icons = { folder: '<svg/>', file: '<svg/>', up: '<svg/>' }
const get = (path: string, mode: RequestMode = 'cors') =>
  siteResponse(data, { method: 'GET', mode }, new URL(`https://a.b${path}`), icons)

test('a file is served under its path, with the type its name gives', async () => {
  const response = get('/docs/b.txt')
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('content-type'), 'text/plain; charset=utf-8')
  assert.equal(await response.text(), 'b')
})

test('a folder is its page, or its listing when it has none', async () => {
  assert.equal(await get('/').text(), '<h1>hi</h1>')
  const listing = get('/docs/')
  assert.equal(listing.status, 200)
  const text = await listing.text()
  assert.match(text, /b\.txt/u)
  assert.match(text, /a\.md/u)
  // A folder named without its slash moves to it, so its relative links resolve.
  const moved = get('/docs')
  assert.equal(moved.status, 302)
  assert.equal(moved.headers.get('location'), 'https://a.b/docs/')
  // Any folder can be listed instead of shown, even when it has a page.
  assert.equal(get('/?force_dir_view=1').status, 200)
  assert.equal(get('/docs/?force_dir_view=1').status, 200)
})

test('a Markdown document opened as a page is the Markdown page', async () => {
  const page = await get('/docs/a.md', 'navigate')
  assert.equal(page.headers.get('content-type'), 'text/html; charset=utf-8')
  const text = await page.text()
  assert.match(text, /canvas-markdown/u)
  assert.match(text, /"# a"/u)
  // The same file asked for as a resource is the document itself.
  assert.equal(await get('/docs/a.md').text(), '# a')
})

test('what the site does not have is not served', async () => {
  assert.equal(get('/missing').status, 404)
  assert.equal(get('/..%2f..%2fetc%2fpasswd').status, 404)
  const head = siteResponse(
    data,
    { method: 'HEAD', mode: 'cors' },
    new URL('https://a.b/docs/b.txt'),
    icons,
  )
  assert.equal(head.status, 200)
  assert.equal(head.body, null)
})
