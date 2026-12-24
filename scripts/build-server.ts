// The npm package's program: one `canvas.mjs` with every dependency and the terminal engine.
import { chmod, mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { build } from 'esbuild'
import { readBuildInfo, serverBuildModule } from './build-info.ts'
import { bundleOptions } from '../server/cli-bundle.ts'

const outfile = join(import.meta.dirname, '../dist/canvas.mjs')
const result = await build({
  ...bundleOptions(serverBuildModule(readBuildInfo())),
  outfile,
  metafile: true,
})
await chmod(outfile, 0o755)
// What went into the bundle, for the third-party notices the build writes after the frontend.
const list = join(dirname(outfile), '.notices/server.json')
await mkdir(dirname(list), { recursive: true })
await writeFile(list, JSON.stringify(Object.keys(result.metafile.inputs)))
