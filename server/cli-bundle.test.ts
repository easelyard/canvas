import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { bundleOptions } from './cli-bundle.ts'

const root = fileURLToPath(new URL('../', import.meta.url))

// A server copies its one-file CLI to every machine it connects, and nothing beside it. Built the
// way `canvas.mjs` is, alone in an empty folder, the bundle must still have its terminal engine.
test('the one-file build carries its terminal engine, so a lone copy is whole', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'canvas-bundle-'))
  try {
    await build({
      ...bundleOptions(),
      entryPoints: undefined,
      stdin: {
        contents:
          "import { cellWidth } from './server/ghostty/module.ts'\nprocess.stdout.write(JSON.stringify([cellWidth('a'), cellWidth('中'), cellWidth('👍🏽')]))",
        resolveDir: root,
        loader: 'ts',
      },
      outfile: join(folder, 'probe.mjs'),
    })
    assert.deepEqual(await readdir(folder), ['probe.mjs'], 'nothing is written beside it')
    const widths = execFileSync(process.execPath, ['probe.mjs'], { cwd: folder, encoding: 'utf8' })
    assert.deepEqual(JSON.parse(widths), [1, 2, 2])
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})
