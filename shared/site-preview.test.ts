import test from 'node:test'
import assert from 'node:assert/strict'
import { siteUrl } from './site-preview.ts'

const base = 'https://abcdef.localhost'

test('a site path is written once, whatever its names hold', () => {
  // A space, a non-ASCII name and a query stay themselves; URL writes each once.
  assert.equal(siteUrl('/report 2024.html', base)?.href, `${base}/report%202024.html`)
  assert.equal(
    siteUrl('/资料/报告.html', base)?.href,
    `${base}/%E8%B5%84%E6%96%99/%E6%8A%A5%E5%91%8A.html`,
  )
  assert.equal(siteUrl('/docs?view=all#top', base)?.href, `${base}/docs?view=all#top`)
  // A path already written is not written again: `%20` stays one space, not three characters.
  assert.equal(siteUrl('/report%202024.html', base)?.href, `${base}/report%202024.html`)
  assert.equal(siteUrl('/100%25.html', base)?.href, `${base}/100%25.html`)
  assert.equal(siteUrl('/docs/', base)?.href, `${base}/docs/`)
})

test('an address outside the site is not a site path', () => {
  assert.equal(siteUrl('https://elsewhere.example/x', base), undefined)
  assert.equal(siteUrl('//elsewhere.example/x', base), undefined)
  assert.equal(siteUrl('/', 'not a url'), undefined)
})
