import test from 'node:test'
import assert from 'node:assert/strict'
import { livePageUrl } from './live.ts'

test('a stream page is http or https, and nothing else is a link', () => {
  // A server names the page: a page of another scheme is not one to open, copy or show.
  for (const value of [
    'javascript:alert(1)',
    'JaVaScRiPt:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'file:///etc/passwd',
    'chrome://settings',
    'not a url',
    '',
    undefined,
    42,
  ])
    assert.equal(livePageUrl(value), undefined)

  assert.equal(livePageUrl('https://asciinema.org/s/41'), 'https://asciinema.org/s/41')
  assert.equal(livePageUrl('http://box.local:4000/s/7'), 'http://box.local:4000/s/7')
})
