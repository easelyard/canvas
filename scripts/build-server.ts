// The npm package's program: one `canvas.mjs` with every dependency and the terminal engine.
import { chmod } from 'node:fs/promises'
import { join } from 'node:path'
import { build } from 'esbuild'
import { readBuildInfo, serverBuildModule } from './build-info.ts'
import { bundleOptions } from '../server/cli-bundle.ts'

const outfile = join(import.meta.dirname, '../dist/canvas.mjs')
await build({
  ...bundleOptions(serverBuildModule(readBuildInfo())),
  outfile,
})
await chmod(outfile, 0o755)
