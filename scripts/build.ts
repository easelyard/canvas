// Builds Canvas from source: the terminal engine, the server bundle and the web frontend.
// `--web` builds only the standalone frontend; `--wasm` only the terminal engine.
import { spawnSync } from 'node:child_process'
import { chmod, copyFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { build as esbuild } from 'esbuild'
import { build as vite } from 'vite'
import { readBuildInfo, serverBuildModule } from './build-info.ts'
import { bundleOptions } from '../server/cli-bundle.ts'

const root = dirname(import.meta.dirname)
process.chdir(root)

const option = process.argv[2]
if (option !== undefined && option !== '--web' && option !== '--wasm') {
  console.error('usage: node scripts/build.ts [--web | --wasm]')
  process.exit(2)
}

function run(command: string, args: string[]) {
  const result = spawnSync(command, args, { stdio: 'inherit' })
  if (result.status !== 0) process.exit(result.status ?? 1)
}

/** The terminal engine; free when the checkout already has a current ghostty-vt.wasm. */
function buildWasm() {
  run('bash', ['wasm/ghostty/build.sh'])
}

/** The frontend may be hosted without the npm package; its licence refers to the project LICENSE. */
async function buildWeb() {
  await vite()
  await copyFile(join(root, 'LICENSE'), join(root, 'dist/web/LICENSE'))
}

/** The npm package's program: one `canvas.mjs` with every dependency and the terminal engine. */
async function buildServer() {
  const outfile = join(root, 'dist/canvas.mjs')
  await esbuild({
    ...bundleOptions(serverBuildModule(readBuildInfo())),
    outfile,
  })
  await chmod(outfile, 0o755)
}

if (option === '--wasm') {
  buildWasm()
} else if (option === '--web') {
  await buildWeb()
} else {
  buildWasm()
  await buildServer()
  await buildWeb()
}
