// Builds Canvas from source: the terminal engine, the server bundle and the web frontend.
// `--web` builds only the standalone frontend; `--wasm` only the terminal engine.
import { spawnSync } from 'node:child_process'
import { chmod, copyFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { build as esbuild } from 'esbuild'
import { build as vite, type Plugin } from 'vite'
import { readBuildInfo, serverBuildModule } from './build-info.ts'
import { collectNotices } from './notices.ts'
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
  const webModules = new Set<string>()
  const collectPlugin: Plugin = {
    name: 'canvas-collect-notices',
    generateBundle(_options, bundle) {
      for (const output of Object.values(bundle)) {
        if (output.type === 'chunk') {
          for (const id of output.moduleIds) webModules.add(id)
        }
      }
    },
  }
  await vite({ plugins: [collectPlugin] })
  await copyFile(join(root, 'LICENSE'), join(root, 'dist/web/LICENSE'))
  await writeFile(
    join(root, 'dist/web/THIRD-PARTY-NOTICES.txt'),
    collectNotices(webModules, { fonts: true }),
  )
}

/** The npm package's program: one `canvas.mjs` with every dependency and the terminal engine. */
async function buildServer() {
  const outfile = join(root, 'dist/canvas.mjs')
  const result = await esbuild({
    ...bundleOptions(serverBuildModule(readBuildInfo())),
    metafile: true,
    outfile,
  })
  await chmod(outfile, 0o755)
  await writeFile(
    join(root, 'dist/THIRD-PARTY-NOTICES.txt'),
    collectNotices(Object.keys(result.metafile.inputs), { ghostty: true }),
  )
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
