import test from 'node:test'
import assert from 'node:assert/strict'
import { defaultAncestors, frameAncestors, originAllowed } from './ancestors.ts'

test('the default list is the production frontends and loopback for development', () => {
  assert.deepEqual(frameAncestors(), defaultAncestors)
  assert.deepEqual(frameAncestors('  '), defaultAncestors)
  assert.deepEqual(frameAncestors('https://a.example  http://localhost:*'), [
    'https://a.example',
    'http://localhost:*',
  ])
  for (const invalid of ['a.example', "'self'", 'https://a.example/path', 'https://*', '*'])
    assert.throws(() => frameAncestors(invalid), /Invalid frame ancestor/u, invalid)
})

test('an origin is allowed only as frame-ancestors would allow it, scheme for scheme', () => {
  const allowed = (origin: string) => originAllowed(origin, defaultAncestors)
  for (const origin of [
    'https://c.zzs1.cn',
    'https://c.zzi.su',
    'https://canvas-c0k.pages.dev',
    'https://feat-x.canvas-c0k.pages.dev',
    'https://a.b.canvas-c0k.pages.dev',
    'https://127.0.0.1:5173',
    'http://127.0.0.1:3010',
    'http://localhost:5173',
    'http://localhost',
  ])
    assert(allowed(origin), origin)
  for (const origin of [
    'http://c.zzs1.cn',
    'https://c.zzs1.cn:8443',
    'https://evil.c.zzs1.cn',
    'https://c.zzs1.cn.evil.example',
    'https://evilcanvas-c0k.pages.dev',
    'https://localhost:5173',
    'http://127.0.0.2:3010',
    'https://c.zzs1.cn/',
    'null',
    '',
  ])
    assert(!allowed(origin), origin)
})
