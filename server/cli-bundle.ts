// The one-file Canvas build: the CLI, the server it starts and every dependency.
import { fileURLToPath } from 'node:url'
import type { BuildOptions, Plugin } from 'esbuild'

const root = fileURLToPath(new URL('../', import.meta.url))

/** How `canvas.mjs` is built; `buildInfo` replaces the unversioned source module. */
export function bundleOptions(buildInfoModule?: string): BuildOptions {
  const plugins: Plugin[] = buildInfoModule
    ? [
        {
          name: 'canvas-build-info',
          setup(build) {
            build.onLoad({ filter: /[\\/]server[\\/]build-info\.ts$/ }, () => ({
              contents: buildInfoModule,
              loader: 'js',
            }))
          },
        },
      ]
    : []
  return {
    absWorkingDir: root,
    entryPoints: ['cli/main.ts'],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    // CommonJS dependencies (ws) still call require; optional native addons stay out.
    banner: {
      js: "import { createRequire as __canvasRequire } from 'node:module'\nconst require = __canvasRequire(import.meta.url)",
    },
    external: ['bufferutil', 'utf-8-validate', 'esbuild'],
    define: { __CANVAS_BUNDLE__: 'true' },
    legalComments: 'none',
    logLevel: 'warning',
    plugins,
  }
}

/** The payload a source-mode server deploys to SSH machines, built in memory. */
export async function bundleCli(): Promise<Buffer> {
  const { build } = await import('esbuild')
  const result = await build({ ...bundleOptions(), write: false, outfile: 'canvas.mjs' })
  return Buffer.from(result.outputFiles[0]!.contents)
}
