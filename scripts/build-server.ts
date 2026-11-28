// The npm package's program: one `canvas.mjs` with every dependency, the terminal engine beside it.
import { chmod, copyFile, mkdir, rm } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { readBuildInfo, serverBuildModule } from '../build-info.config.ts'
import { bundleOptions } from '../server/cli-bundle.ts'

const root = fileURLToPath(new URL('../', import.meta.url))
const dist = new URL('../dist/', import.meta.url)
for (const path of ['canvas.mjs', 'ghostty-vt.wasm', 'cli', 'server', 'shared'])
  await rm(new URL(path, dist), { recursive: true, force: true })
await mkdir(dist, { recursive: true })
await build({
  ...bundleOptions(serverBuildModule(readBuildInfo(root))),
  outfile: fileURLToPath(new URL('canvas.mjs', dist)),
})
// The terminal engine is loaded from beside the program.
await copyFile(
  new URL('../server/ghostty/ghostty-vt.wasm', import.meta.url),
  new URL('ghostty-vt.wasm', dist),
)
await chmod(new URL('canvas.mjs', dist), 0o755)
