import test from 'node:test'
import assert from 'node:assert/strict'
import { livePageUrl, liveStreamShortId } from './live.ts'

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

test('a stream is named by the start of its page, as the server’s own pages name it', () => {
  assert.equal(liveStreamShortId('173696', 'https://asciinema.org/s/1CBDeyfCe5Hmb'), '1CBD')
  assert.equal(liveStreamShortId('173707', 'https://asciinema.org/s/VxePq2Rk9t'), 'VxeP')
  // A page under a path, and the same page with its trailing slash.
  assert.equal(liveStreamShortId('9', 'https://box.local/asciinema/s/7'), '7')
  assert.equal(liveStreamShortId('9', 'https://box.local/asciinema/s/7/'), '7')
  // Nothing to take from the address: the number the server gave stands in.
  assert.equal(liveStreamShortId('173696', ''), '173696')
  assert.equal(liveStreamShortId('173696', 'not a url'), '173696')
  assert.equal(liveStreamShortId('173696', 'https://asciinema.org/'), '173696')
})
