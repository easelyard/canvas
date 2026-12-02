// The preview origin's static files, in `dist/preview`: its shell, the shell's service worker, the
// Markdown page and a folder's listing, with the headers that keep the shell to the Canvas pages
// allowed to embed it.
// They are deployed on their own (`npm run deploy:preview`) and are no part of the npm package.
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { build, type BuildOptions, type Plugin } from 'esbuild'
import { frameAncestors } from '../preview/ancestors.ts'
import { katexStylesheet, woff2Only } from '../katex.config.ts'

const root = fileURLToPath(new URL('../', import.meta.url))
const out = `${root}dist/preview/`
const folder = `${out}__canvas__/`
const require = createRequire(import.meta.url)
// One list makes both the header and the shell's own check.
const ancestors = frameAncestors(process.env.CANVAS_PREVIEW_ANCESTORS)

const lucide = JSON.parse(
  await readFile(require.resolve('@iconify-json/lucide/icons.json'), 'utf8'),
) as {
  icons: Record<string, { body: string }>
  aliases: Record<string, { parent: string }>
}
const icon = (name: string) =>
  `<svg viewBox="0 0 24 24" aria-hidden="true">${(lucide.icons[name] ?? lucide.icons[lucide.aliases[name]!.parent]!).body}</svg>`
const alertIcons = {
  note: icon('info'),
  tip: icon('lightbulb'),
  important: icon('message-square-warning'),
  warning: icon('triangle-alert'),
  caution: icon('octagon-alert'),
}

const katexWoff2: Plugin = {
  name: 'canvas-katex-woff2',
  setup(build) {
    build.onLoad({ filter: katexStylesheet }, async ({ path }) => ({
      contents: woff2Only(await readFile(path, 'utf8')),
      loader: 'css',
    }))
  },
}
const common: BuildOptions = {
  absWorkingDir: root,
  bundle: true,
  minify: true,
  target: 'es2022',
  outdir: folder,
  logLevel: 'warning',
}

await rm(out, { recursive: true, force: true })
await mkdir(folder, { recursive: true })
await build({
  ...common,
  entryPoints: { shell: 'preview/shell.ts', sw: 'preview/sw.ts' },
  format: 'iife',
  define: {
    __CANVAS_PREVIEW_ANCESTORS__: JSON.stringify(ancestors),
    __CANVAS_LISTING_ICONS__: JSON.stringify({
      folder: icon('folder'),
      file: icon('file'),
      up: icon('corner-left-up'),
    }),
  },
})
await build({
  ...common,
  entryPoints: {
    markdown: 'preview/markdown.ts',
    listing: 'preview/listing.css',
    katex: require.resolve('katex/dist/katex.min.css'),
  },
  format: 'esm',
  splitting: true,
  chunkNames: 'chunks/[name]-[hash]',
  assetNames: 'assets/[name]-[hash]',
  loader: { '.woff2': 'file' },
  plugins: [katexWoff2],
  define: { __CANVAS_ALERT_ICONS__: JSON.stringify(alertIcons) },
})
await copyFile(`${root}preview/shell.html`, `${folder}shell.html`)
// Everything else on the origin is a 404 (`not_found_handling`), so a site lives only in the
// browser that previews it. Hashed files never change; the shell and its worker are always fresh.
await writeFile(
  `${out}_headers`,
  `/__canvas__/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer

/__canvas__/shell.html
  Cache-Control: no-store
  Content-Security-Policy: frame-ancestors ${ancestors.join(' ')}

/__canvas__/sw.js
  Cache-Control: no-store
  Service-Worker-Allowed: /

/__canvas__/chunks/*
  Cache-Control: public, max-age=31536000, immutable

/__canvas__/assets/*
  Cache-Control: public, max-age=31536000, immutable
`,
)
