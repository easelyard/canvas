// The npm package's program: one `canvas.mjs` with every dependency and the terminal engine.
import { chmod, mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { build } from 'esbuild'
import { readBuildInfo, serverBuildModule } from './build-info.ts'
import { bundleOptions } from '../server/cli-bundle.ts'

const dist = join(import.meta.dirname, '../dist')
const outfile = join(dist, 'canvas.mjs')
// The engine used to sit beside the program; an older build's copy goes with the rest.
for (const path of ['canvas.mjs', 'ghostty-vt.wasm', 'cli', 'server', 'shared'])
  await rm(join(dist, path), { recursive: true, force: true })
await mkdir(dist, { recursive: true })
await build({
  ...bundleOptions(serverBuildModule(readBuildInfo())),
  outfile,
})
await chmod(outfile, 0o755)
