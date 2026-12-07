import test from 'node:test'
import assert from 'node:assert/strict'
import { zipSync, strToU8 } from 'fflate'
import {
  resolveSitePath,
  SiteArchiveError,
  siteContentType,
  siteLabel,
  siteLayout,
  siteListing,
  siteOrigin,
  sitePage,
  sitePlan,
  listSite,
} from './site-preview.ts'

test('every Asset previews as a site: its one archive, else its files, at a page or a listing', () => {
  assert.deepEqual(sitePlan(['report.html']), { kind: 'files', root: '', entry: '/report.html' })
  assert.deepEqual(sitePlan(['site.ZIP']), { kind: 'archive', path: 'site.ZIP' })
  assert.deepEqual(sitePlan(['README.md']), { kind: 'files', root: '', entry: '/README.md' })
  assert.deepEqual(sitePlan(['index.html', 'style.css']), {
    kind: 'files',
    root: '',
    entry: '/index.html',
  })
  // Without a page, the site opens at its top folder, which lists what it holds.
  assert.deepEqual(sitePlan(['photo.png']), { kind: 'files', root: '', entry: '/' })
  assert.deepEqual(sitePlan(['a.css', 'b.js']), { kind: 'files', root: '', entry: '/' })
  assert.deepEqual(sitePlan(['out/a.css', 'out/b.js']), { kind: 'files', root: 'out', entry: '/' })
  assert.equal(sitePlan([]), undefined)
})

test('a site opens at index.html, then index.md, then README.md, under the folders all share', () => {
  assert.equal(siteLayout(['README.md', 'index.md', 'index.html'])?.entry, '/index.html')
  assert.equal(siteLayout(['README.md', 'index.md'])?.entry, '/index.md')
  assert.equal(siteLayout(['README.md', 'docs/a.md'])?.entry, '/README.md')
  // A folder's page is found in any case of its name, an exact name first.
  assert.equal(siteLayout(['readme.md', 'docs/a.md'])?.entry, '/readme.md')
  assert.equal(siteLayout(['Index.HTML', 'readme.md'])?.entry, '/Index.HTML')
  assert.equal(siteLayout(['readme.md', 'README.md', 'a.css'])?.entry, '/README.md')
  // A page in a subfolder is not the site's own: the top folder lists it.
  assert.deepEqual(siteLayout(['docs/index.html', 'style.css']), { root: '', entry: '/' })
  assert.deepEqual(siteLayout(['dist/site/index.html', 'dist/site/js/app.js']), {
    root: 'dist/site',
    entry: '/index.html',
  })
  // A prefix of a name is no folder.
  assert.deepEqual(siteLayout(['site/index.html', 'site2/x.css']), { root: '', entry: '/' })
  assert.equal(siteLayout([]), undefined)
  assert.deepEqual(siteLayout(['only/page.html']), { root: 'only', entry: '/page.html' })
})

test("a page of an Asset's site is named by its path in the site", () => {
  const plan = sitePlan(['out/index.html', 'out/docs/guide.md', 'out/app.js'])
  assert.equal(sitePage(plan, 'out/docs/guide.md'), '/docs/guide.md')
  assert.equal(sitePage(plan, 'out/index.html'), '/index.html')
  assert.equal(sitePage(plan, 'out/app.js'), undefined)
  assert.equal(sitePage(sitePlan(['a.zip']), 'a.zip'), undefined)
  assert.equal(sitePage(undefined, 'index.html'), undefined)
})

test('a request reaches only a file the site has, as a static host finds it', () => {
  const files = new Set([
    'index.html',
    'about.html',
    'docs/index.md',
    'docs/a b.html',
    'img/logo.png',
    'blog/README.md',
  ])
  assert.deepEqual(resolveSitePath('/', files), { path: 'index.html' })
  assert.deepEqual(resolveSitePath('/img/logo.png', files), { path: 'img/logo.png' })
  assert.deepEqual(resolveSitePath('/about', files), { path: 'about.html' })
  assert.deepEqual(resolveSitePath('/docs/', files), { path: 'docs/index.md' })
  assert.deepEqual(resolveSitePath('/blog/', files), { path: 'blog/README.md' })
  assert.deepEqual(resolveSitePath('/docs', files), { redirect: '/docs/' })
  assert.deepEqual(resolveSitePath('/docs/a%20b.html', files), { path: 'docs/a b.html' })
  // A folder's page is matched as the site's own entry is, in any case of its name.
  const mixed = new Set(['readme.md', 'guide/Index.Md', 'guide/x.md', 'deep/a/README.MD'])
  assert.deepEqual(resolveSitePath('/', mixed), { path: 'readme.md' })
  assert.deepEqual(resolveSitePath('/guide/', mixed), { path: 'guide/Index.Md' })
  assert.deepEqual(resolveSitePath('/guide', mixed), { redirect: '/guide/' })
  assert.deepEqual(resolveSitePath('/deep/a/', mixed), { path: 'deep/a/README.MD' })
  // A folder's page is its own, never one of a subfolder: one without a page is listed.
  assert.deepEqual(resolveSitePath('/deep/', mixed), { listing: 'deep' })
  assert.deepEqual(resolveSitePath('/img', files), { redirect: '/img/' })
  assert.deepEqual(resolveSitePath('/img/', files), { listing: 'img' })
  for (const refused of [
    '/../index.html',
    '/docs/../index.html',
    '/docs/%2e%2e/index.html',
    '/%2e%2e%2findex.html',
    '/docs//index.md',
    '/./index.html',
    '/missing.html',
    '/missing/',
    '/index.html/',
    '/%E0%A4%A',
    'index.html',
    '/index.html%00',
    `/${'a'.repeat(5000)}`,
  ])
    assert.equal(resolveSitePath(refused, files), undefined, refused)
})

test('force_dir_view lists a folder even when it has a page, and keeps asking on the way there', () => {
  const files = new Set(['index.html', 'docs/index.md', 'docs/a.md'])
  assert.deepEqual(resolveSitePath('/', files, true), { listing: '' })
  assert.deepEqual(resolveSitePath('/docs/', files, true), { listing: 'docs' })
  assert.deepEqual(resolveSitePath('/docs', files, true), { redirect: '/docs/?force_dir_view=1' })
  // A file is still the file.
  assert.deepEqual(resolveSitePath('/docs/a.md', files, true), { path: 'docs/a.md' })
})

test("a listing holds a folder's folders, then its files, in the tree's order, with what is known", () => {
  const files = new Map([
    ['b.txt', { size: 2, modified: 5 }],
    ['file10.png', { size: 10 }],
    ['file2.png', { size: 3, modified: 1 }],
    ['docs/a.md', { size: 1, modified: 7 }],
    ['docs/deep/c.md', { size: 1, modified: 9 }],
    ['Assets/x.css', {}],
  ])
  assert.deepEqual(siteListing(files, ''), {
    path: '',
    entries: [
      { name: 'Assets', folder: true },
      { name: 'docs', folder: true, modified: 9 },
      { name: 'b.txt', folder: false, size: 2, modified: 5 },
      { name: 'file2.png', folder: false, size: 3, modified: 1 },
      { name: 'file10.png', folder: false, size: 10 },
    ],
  })
  assert.deepEqual(siteListing(files, 'docs'), {
    path: 'docs',
    entries: [
      { name: 'deep', folder: true, modified: 9 },
      { name: 'a.md', folder: false, size: 1, modified: 7 },
    ],
  })
})

test('a file is served with the type a static host gives it', () => {
  assert.equal(siteContentType('index.html'), 'text/html; charset=utf-8')
  assert.equal(siteContentType('app.mjs'), 'text/javascript; charset=utf-8')
  assert.equal(siteContentType('data.json'), 'application/json; charset=utf-8')
  assert.equal(siteContentType('icon.svg'), 'image/svg+xml; charset=utf-8')
  assert.equal(siteContentType('doc.md'), 'text/markdown; charset=utf-8')
  assert.equal(siteContentType('logo.png'), 'image/png')
  assert.equal(siteContentType('module.wasm'), 'application/wasm')
  assert.equal(siteContentType('unknown.bin-x'), 'application/octet-stream')
})

test('an archive lists its plain files and refuses what it cannot hold', async () => {
  const archive = zipSync({
    'site/index.html': strToU8('<h1>hi</h1>'),
    'site/css/': new Uint8Array(),
    'site/css/app.css': strToU8('body{}'),
    '__MACOSX/site/._index.html': strToU8('x'),
    'site/../escape.html': strToU8('x'),
    '/absolute.html': strToU8('x'),
  })
  // Names and sizes only: the worker inflates each file when it is asked for.
  const entries = await listSite(archive)
  assert.deepEqual(
    entries.sort((a, b) => a.name.localeCompare(b.name)),
    [
      { name: 'site/css/app.css', size: 6 },
      { name: 'site/index.html', size: 11 },
    ],
  )
  assert.deepEqual(siteLayout(entries.map((entry) => entry.name)), {
    root: 'site',
    entry: '/index.html',
  })
  await assert.rejects(listSite(strToU8('not a zip')), (error: unknown) => {
    assert(error instanceof SiteArchiveError)
    assert.equal(error.reason, 'unreadable')
    return true
  })
  const many = Object.fromEntries(
    Array.from({ length: 10_001 }, (_, index) => [`f${index}.txt`, new Uint8Array()]),
  )
  await assert.rejects(
    listSite(zipSync(many, { level: 0 })),
    (error: unknown) => error instanceof SiteArchiveError && error.reason === 'large',
  )
})

test('each Asset of each server has its own stable subdomain', async () => {
  const label = await siteLabel('https://canvas.example/', 'a1')
  assert.match(label, /^[a-z2-7]{32}$/u)
  assert.equal(await siteLabel('https://canvas.example/', 'a1'), label)
  assert.notEqual(await siteLabel('https://canvas.example/', 'a2'), label)
  assert.notEqual(await siteLabel('https://other.example/', 'a1'), label)
})

test('the preview origin comes only from a template that puts the label first', () => {
  const label = 'abc'
  assert.equal(siteOrigin('https://{id}.fwd.qzz.io', label), 'https://abc.fwd.qzz.io')
  assert.equal(siteOrigin('https://{id}.fwd.qzz.io/', label), 'https://abc.fwd.qzz.io')
  assert.equal(siteOrigin('http://{id}.localhost:8787', label), 'http://abc.localhost:8787')
  for (const template of [
    undefined,
    '',
    'https://fwd.qzz.io',
    'http://{id}.fwd.qzz.io',
    'https://x{id}.fwd.qzz.io',
    'https://{id}.fwd.qzz.io/path',
    'https://{id}.fwd.qzz.io?q',
    'https://user@{id}.fwd.qzz.io',
    'javascript:{id}',
  ])
    assert.equal(siteOrigin(template, label), undefined, String(template))
})
