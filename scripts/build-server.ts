// The npm package's program: one `canvas.mjs` with every dependency and the terminal engine.
import { chmod, mkdir, rm } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { readBuildInfo, serverBuildModule } from './build-info.ts'
import { bundleOptions } from '../server/cli-bundle.ts'

const root = fileURLToPath(new URL('../', import.meta.url))
const dist = new URL('../dist/', import.meta.url)
// The engine used to sit beside the program; an older build's copy goes with the rest.
for (const path of ['canvas.mjs', 'ghostty-vt.wasm', 'cli', 'server', 'shared'])
  await rm(new URL(path, dist), { recursive: true, force: true })
await mkdir(dist, { recursive: true })
await build({
  ...bundleOptions(serverBuildModule(readBuildInfo(root))),
  outfile: fileURLToPath(new URL('canvas.mjs', dist)),
})
await chmod(new URL('canvas.mjs', dist), 0o755)
