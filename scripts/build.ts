// Builds Canvas from source: the terminal engine, the server bundle and the web frontend.
// `--web` builds only the standalone frontend; `--wasm` only the terminal engine.
import { spawnSync } from 'node:child_process'
import { chmod, mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { build as esbuild } from 'esbuild'
import { build as vite } from 'vite'
import { readBuildInfo, serverBuildModule } from './build-info.ts'
import { writeNotices } from './notices.ts'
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

/** The npm package's program: one `canvas.mjs` with every dependency and the terminal engine. */
async function buildServer() {
  const outfile = join(root, 'dist/canvas.mjs')
  const result = await esbuild({
    ...bundleOptions(serverBuildModule(readBuildInfo())),
    outfile,
    metafile: true,
  })
  await chmod(outfile, 0o755)
  // What went into the bundle, for the third-party notices the web build completes.
  const list = join(root, 'dist/.notices/server.json')
  await mkdir(dirname(list), { recursive: true })
  await writeFile(list, JSON.stringify(Object.keys(result.metafile!.inputs)))
}

if (option === '--wasm') {
  buildWasm()
} else if (option === '--web') {
  await vite()
  await writeNotices({ packageFile: false, terminalEngine: false })
} else {
  buildWasm()
  await buildServer()
  await vite()
  await writeNotices({ packageFile: true })
}
