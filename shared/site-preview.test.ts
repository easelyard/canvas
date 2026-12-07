import test from 'node:test'
import assert from 'node:assert/strict'
import { sitePathOf, siteUrl } from './site-preview.ts'
import { resolveSitePath } from '../web/src/utils/files/site-preview.ts'

const base = 'https://abcdef.localhost'

test('a site path is its files as they are named, written into an address once', () => {
  assert.equal(siteUrl('/report 2024.html', base)?.href, `${base}/report%202024.html`)
  assert.equal(
    siteUrl('/资料/报告.html', base)?.href,
    `${base}/%E8%B5%84%E6%96%99/%E6%8A%A5%E5%91%8A.html`,
  )
  assert.equal(siteUrl('/docs/', base)?.href, `${base}/docs/`)
  // A `%`, `#` or `?` in a name is part of the name, not an escape, a fragment or a query.
  assert.equal(siteUrl('/100%.html', base)?.href, `${base}/100%25.html`)
  assert.equal(siteUrl('/a#b.html', base)?.href, `${base}/a%23b.html`)
  assert.equal(siteUrl('/a?b.html', base)?.href, `${base}/a%3Fb.html`)
})

test('the address of every name finds its own file, the first time and every time', () => {
  const names = ['100%.html', 'a#b.html', 'a?b.html', '报告 2024.html', 'docs/x y.md']
  const files = new Map(names.map((name) => [name, true]))
  for (const name of names) {
    const url = siteUrl(`/${name}`, base)!
    assert.deepEqual(resolveSitePath(url.pathname, files), { path: name }, name)
    // The path bar shows it as it is named.
    assert.equal(sitePathOf(url.pathname), `/${name}`)
  }
})

test('an address outside the site is not a site path', () => {
  // A path starting `//` would name another host: it is refused, never followed.
  assert.equal(siteUrl('//elsewhere.example/x', base), undefined)
  assert.equal(siteUrl('/', 'not a url'), undefined)
  // Climbing never leaves the origin.
  assert.equal(siteUrl('/../x', base)?.origin, base)
})

test('a path the bar cannot decode is shown as it is', () => {
  assert.equal(sitePathOf('/%E0%A4%A'), '/%E0%A4%A')
})
