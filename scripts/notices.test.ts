import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempDisposableSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { packageDirs, packageNotices, renderNotices, vendored, workboxPackages } from './notices.ts'

test('bundled modules map to their node_modules package directories', () => {
  const base = '/repo'
  const dirs = packageDirs(
    [
      '/repo/node_modules/vue/index.mjs',
      '/repo/node_modules/@vue/runtime-core/dist/runtime-core.esm.js?used',
      '/repo/node_modules/@vue/runtime-core/dist/runtime-core.cjs.js',
      '/repo/node_modules/@hono/node-server/index.js',
      '/repo/server/main.ts',
      '\0virtual:module',
      'node_modules/helper/index.js',
    ],
    base,
  )
  assert.deepEqual(dirs, [
    '/repo/node_modules/@hono/node-server',
    '/repo/node_modules/@vue/runtime-core',
    '/repo/node_modules/helper',
    '/repo/node_modules/vue',
  ])
})

test('a package without licence text fails instead of shipping silently', async () => {
  using directory = mkdtempDisposableSync(join(tmpdir(), 'notices-'))
  const pkg = join(directory.path, 'node_modules', 'missing')
  await mkdir(pkg, { recursive: true })
  await writeFile(
    join(pkg, 'package.json'),
    JSON.stringify({ name: 'missing', version: '1.0.0', license: 'MIT' }),
  )
  await assert.rejects(packageNotices([pkg]), /No licence text for missing 1\.0\.0/)
  await writeFile(join(pkg, 'package.json'), JSON.stringify({ name: 'missing', version: '1.0.0' }))
  await assert.rejects(packageNotices([pkg]), /No licence for missing 1\.0\.0/)
  await writeFile(
    join(pkg, 'package.json'),
    JSON.stringify({ name: 'missing', version: '1.0.0', license: 'MIT' }),
  )
  await writeFile(join(pkg, 'LICENSE'), 'MIT text\n')
  const [notice] = await packageNotices([pkg])
  assert.deepEqual(notice, { title: 'missing 1.0.0', licence: 'MIT', texts: ['MIT text\n'] })
})

test('the service worker increases name the workbox runtime packages', () => {
  const script =
    'self["workbox:core:7.4.0"]&&_();self["workbox:routing:7.4.0"]&&_();self["workbox:core:7.4.0"]'
  assert.deepEqual(workboxPackages(script), ['workbox-core', 'workbox-routing'])
  assert.deepEqual(workboxPackages('console.log("workbox:Not-A-Package:beta")'), [])
})

test('rendered notices are sorted and carry each licence text', () => {
  const text = renderNotices([
    { title: 'zeta 1.0.0', licence: 'MIT', texts: ['zeta\n'] },
    { title: 'alpha 2.0.0', licence: 'ISC', texts: ['alpha\n'] },
  ])
  assert.ok(text.indexOf('alpha 2.0.0') < text.indexOf('zeta 1.0.0'))
  assert.match(text, /Licence: ISC\n\nalpha\n/)
  assert.match(text, /Licence: MIT\n\nzeta\n/)
})

test('a browser-only bundle does not list the server terminal engine', async () => {
  const browser = await vendored(false)
  assert.ok(browser.some(({ title }) => title.startsWith('Maple Mono')))
  assert.ok(!browser.some(({ title }) => title.includes('libghostty')))
})
