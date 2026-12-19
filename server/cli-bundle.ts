// The one-file Canvas build: the CLI, the server it starts, every dependency and the terminal
// engine. A server copies this file alone to each machine it connects, so nothing it needs may
// live beside it.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { brotliCompressSync, constants } from 'node:zlib'
import type { BuildOptions, Plugin } from 'esbuild'

const root = dirname(import.meta.dirname)

let engine: string | undefined
/**
 * libghostty-vt, compressed into the bundle: 826 KiB of WebAssembly travel as about 255 KiB. A
 * server run from connection builds this payload when it first connects a machine, so the quality is
 * the one that stays fast (about 50 ms) rather than the slowest, a second, for 10% less.
 */
function embeddedEngine(): string {
  return (engine ??= brotliCompressSync(
    readFileSync(new URL('../wasm/ghostty/ghostty-vt.wasm', import.meta.url)),
    { params: { [constants.BROTLI_PARAM_QUALITY]: 9 } },
  ).toString('base64'))
}

/** How `canvas.mjs` is built; `buildInfo` replaces the unversioned connection module. */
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
  const notices = readFileSync(new URL('../wasm/ghostty/LICENSE', import.meta.url), 'utf8')
  return {
    absWorkingDir: root,
    entryPoints: ['cli/main.ts'],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node26.15.1',
    // CommonJS dependencies (ws) still call require; optional native addons stay out.
    banner: {
      js:
        notices
          .split('\n')
          .map((line) => '// ' + line)
          .join('\n') +
        "\nimport { createRequire as __canvasRequire } from 'node:module'\nconst require = __canvasRequire(import.meta.url)",
    },
    external: ['bufferutil', 'utf-8-validate', 'esbuild'],
    define: {
      __CANVAS_BUNDLE__: 'true',
      __CANVAS_SKILLS__: JSON.stringify(
        Object.fromEntries(
          ['core', 'automation'].map((name) => [
            name,
            readFileSync(join(root, 'skills', 'canvas-' + name, 'SKILL.md'), 'utf8'),
          ]),
        ),
      ),
      __CANVAS_GHOSTTY_WASM__: JSON.stringify(embeddedEngine()),
    },
    legalComments: 'none',
    logLevel: 'warning',
    plugins,
  }
}

/** The payload a connection-mode server deploys to SSH machines, built in memory. */
export async function bundleCli(): Promise<Buffer> {
  const { build } = await import('esbuild')
  const result = await build({ ...bundleOptions(), write: false, outfile: 'canvas.mjs' })
  return Buffer.from(result.outputFiles[0]!.contents)
}
