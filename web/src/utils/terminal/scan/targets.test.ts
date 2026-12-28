import assert from 'node:assert/strict'
import test from 'node:test'
import { activateLink, detectLinks, linkTarget, publicWebUrl } from './targets.ts'

test('terminal hyperlinks resolve web and connection file targets', () => {
  assert.deepEqual(linkTarget('https://example.com/a?b#c'), {
    kind: 'web',
    url: 'https://example.com/a?b#c',
    loopback: false,
  })
  assert.deepEqual(linkTarget('http://[::ffff:8.8.8.8]'), {
    kind: 'web',
    url: 'http://[::ffff:808:808]/',
    loopback: false,
  })
  for (const local of [
    'http://localhost:3000/',
    'http://app.localhost/',
    'http://127.0.0.1:8080/x',
    'http://[::1]:5173/',
    'http://0.0.0.0/',
    'http://localhost./',
    'http://[::ffff:127.0.0.1]:8080/',
    'http://[::ffff:7f00:1]/',
  ])
    assert.equal((linkTarget(local) as { loopback: boolean }).loopback, true, local)
  assert.deepEqual(linkTarget('file:///work/src/app.ts'), {
    kind: 'file',
    path: '/work/src/app.ts',
  })
  assert.deepEqual(
    linkTarget('file://build-host/work/app.ts'),
    { kind: 'file', path: '/work/app.ts' },
    'the OSC 8 host never selects another machine',
  )
  assert.deepEqual(linkTarget('file:///work/My%20Notes/%E6%96%87%E4%BB%B6.md'), {
    kind: 'file',
    path: '/work/My Notes/文件.md',
  })
  assert.deepEqual(linkTarget('file:///work/a%2F..%2Fb.txt'), {
    kind: 'file',
    path: '/work/b.txt',
  })
  assert.deepEqual(linkTarget('file:///C:/My%20Notes/a.md'), {
    kind: 'file',
    path: 'C:/My Notes/a.md',
  })
  assert.deepEqual(linkTarget('file:///srv/app.ts#L12'), {
    kind: 'file',
    path: '/srv/app.ts',
  })
  assert.deepEqual(
    linkTarget('file:///srv/dir/'),
    { kind: 'file', path: '/srv/dir/' },
    'a folder keeps its slash',
  )
  assert.deepEqual(
    linkTarget('file:///srv/./a/../b/.'),
    { kind: 'file', path: '/srv/b/' },
    'URL dot segments resolve',
  )
})

test('unsafe or unknown hyperlinks are ignored', () => {
  for (const uri of [
    'mailto:me@example.com',
    'javascript:alert(1)',
    'ssh://host/x',
    'vscode://file/x',
    'data:text/plain,x',
    'not a url',
    '',
    'https://user:fixture@example.com/',
    'file://user@host/etc/passwd',
    'file://host:22/etc/hosts',
    'file:///bad%ZZ',
    'file:///a%00b',
    'file:///a%0Ab',
    'file:////share/x',
    `https://example.com/${'a'.repeat(8200)}`,
    'https://example.com/\x07',
  ])
    assert.equal(linkTarget(uri), undefined, uri)
  assert.equal(publicWebUrl('https://example.com/'), 'https://example.com/')
  assert.equal(publicWebUrl('http://localhost/'), undefined)
  assert.equal(publicWebUrl('file:///x'), undefined)
})

test('activation dispatches each target to one action', () => {
  const calls: string[] = []
  const actions = {
    openWeb: (url: string) => calls.push(`web ${url}`),
    forwardWeb: (url: string) => calls.push(`forward ${url}`),
    openFile: (path: string) => calls.push(`file ${path}`),
  }
  assert.equal(activateLink('https://example.com/', actions), true)
  assert.equal(activateLink('http://localhost:3000/', actions), true)
  assert.equal(activateLink('file://host/tmp/a%20b.txt', actions), true)
  assert.equal(activateLink('ftp://example.com/', actions), false)
  assert.deepEqual(calls, [
    'web https://example.com/',
    'forward http://localhost:3000/',
    'file /tmp/a b.txt',
  ])
})

const found = (text: string) => detectLinks(text).map((link) => text.slice(link.start, link.end))

test('web addresses in a row are links', () => {
  const text = 'see https://example.com/a?b=1#c and http://localhost:5173/ now'
  assert.deepEqual(detectLinks(text), [
    { start: 4, end: 31, uri: 'https://example.com/a?b=1#c' },
    { start: 36, end: 58, uri: 'http://localhost:5173/' },
  ])
  assert.deepEqual(found('HTTPS://EXAMPLE.COM/x'), ['HTTPS://EXAMPLE.COM/x'])
})

test('punctuation and brackets around an address are prose', () => {
  assert.deepEqual(found('at https://example.com/t, ok'), ['https://example.com/t'])
  assert.deepEqual(found('(see https://example.com/a).'), ['https://example.com/a'])
  assert.deepEqual(found('https://en.wikipedia.org/wiki/Rust_(language))'), [
    'https://en.wikipedia.org/wiki/Rust_(language)',
  ])
  assert.deepEqual(found('[docs](https://example.com/d)!'), ['https://example.com/d'])
  assert.deepEqual(found('网址：https://example.com/页。'), ['https://example.com/页'])
  assert.deepEqual(found('"https://example.com/q" <https://example.com/r>'), [
    'https://example.com/q',
    'https://example.com/r',
  ])
})

test('an address stops at a pane border', () => {
  assert.deepEqual(found('https://example.com/a│https://example.com/b'), [
    'https://example.com/a',
    'https://example.com/b',
  ])
})

test('what the link rules refuse is not a link', () => {
  assert.deepEqual(
    found(`https://${['user', 'pw'].join(':')}@example.com/ http:// ftp://example.com file:///etc`),
    [],
  )
  assert.deepEqual(found('no links here: example.com'), [])
})
