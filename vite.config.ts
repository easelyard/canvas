import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { defineConfig, type Plugin } from 'vite'
import { icons as lucide } from '@iconify-json/lucide'
import { VitePWA } from 'vite-plugin-pwa'
import { notificationWorker, pwaOptions } from './scripts/pwa.ts'
import vue from '@vitejs/plugin-vue'
import ui from '@nuxt/ui/vite'
import VueI18nPlugin from '@intlify/unplugin-vue-i18n/vite'
import { fileURLToPath } from 'node:url'
import { readBuildInfo } from './scripts/build-info.ts'
import { contentFontsPlugin } from './scripts/fonts.ts'
import { katexStylesheet, woff2Only } from './scripts/katex.ts'

const buildInfo = readBuildInfo()

let noticeFiles = 0
/** Lists the modules of a built frontend bundle for the third-party notices the build writes. */
function noticeModules(): Plugin {
  return {
    name: 'canvas-notice-modules',
    apply: 'build',
    async generateBundle(_options, bundle) {
      const modules = new Set<string>()
      for (const output of Object.values(bundle))
        if (output.type === 'chunk') output.moduleIds.forEach((id) => modules.add(id))
      const directory = join(import.meta.dirname, 'dist/.notices')
      await mkdir(directory, { recursive: true })
      // The page and each worker bundle have their own plugin instance and graph.
      await writeFile(
        join(directory, `modules-${process.pid}-${noticeFiles++}.json`),
        JSON.stringify([...modules]),
      )
    },
  }
}

export default defineConfig({
  base: './',
  root: 'web',
  worker: {
    format: 'es',
    plugins: () => [noticeModules()],
    rolldownOptions: {
      output: {
        entryFileNames: 'assets/code-preview/[name]-[hash].js',
        chunkFileNames: 'assets/code-preview/[name]-[hash].js',
      },
    },
  },
  define: {
    __CANVAS_FRONTEND_BUILD__: JSON.stringify(buildInfo),
    __CANVAS_DEVICE_ICONS__: JSON.stringify(
      Object.fromEntries(
        ['monitor', 'laptop', 'tablet', 'smartphone'].map((name) => [
          name,
          lucide.icons[name].body,
        ]),
      ),
    ),
  },
  plugins: [
    noticeModules(),
    {
      name: 'canvas-katex-woff2',
      enforce: 'pre',
      transform(code, id) {
        if (katexStylesheet.test(id)) return woff2Only(code)
      },
    },
    {
      name: 'canvas-build-info',
      generateBundle() {
        this.emitFile({
          type: 'asset',
          fileName: 'build-info.json',
          source: JSON.stringify(buildInfo) + '\n',
        })
        this.emitFile({
          type: 'asset',
          fileName: notificationWorker.fileName,
          source: notificationWorker.source,
        })
      },
    },
    contentFontsPlugin(),
    VitePWA(pwaOptions),
    vue(),
    VueI18nPlugin({ include: fileURLToPath(new URL('./web/src/locales/**', import.meta.url)) }),
    ui({
      prose: true,
      router: false,
      autoImport: false,
      components: false,
      dts: false,
      icon: { clientBundle: { scan: { globInclude: ['src/**/*.{vue,ts}'] } } },
      ui: {
        colors: { primary: 'peach', neutral: 'canvas' },
        // Neutral hover states share one inverted overlay (black in light, white in dark); coloured
        // variants keep their colour tint. Component themes stay upstream's.
        button: {
          // A trigger says that what it opens is open: `active` changes nothing without a colour and
          // variant, so every bare `:active` in the app gets these; a card header's UTheme overrides
          // them with the card's own colour.
          defaultVariants: { activeColor: 'neutral', activeVariant: 'soft' },
          compoundVariants: [
            ...(['outline', 'soft', 'subtle', 'ghost'] as const).map((variant) => ({
              color: 'neutral',
              variant,
              class: 'hover:bg-inverted/10 active:bg-inverted/10',
            })),
            // An open trigger keeps the same neutral overlay instead of an opaque elevated surface.
            { active: true, color: 'neutral', variant: 'soft', class: 'bg-inverted/10' },
          ],
        },
        input: {
          variants: {
            variant: {
              soft: 'hover:bg-inverted/10 focus:bg-inverted/10',
              ghost: 'hover:bg-inverted/10 focus:bg-inverted/10',
            },
          },
        },
        textarea: {
          variants: {
            variant: {
              soft: 'hover:bg-inverted/10 focus:bg-inverted/10',
              ghost: 'hover:bg-inverted/10 focus:bg-inverted/10',
            },
          },
        },
        select: {
          variants: {
            variant: {
              outline: 'hover:bg-inverted/10',
              subtle: 'hover:bg-inverted/10',
              soft: 'hover:bg-inverted/10 focus:bg-inverted/10',
              ghost: 'hover:bg-inverted/10 focus:bg-inverted/10',
            },
          },
          compoundVariants: [
            { class: { item: 'data-highlighted:not-data-disabled:before:bg-inverted/10' } },
          ],
        },
        selectMenu: {
          variants: {
            variant: {
              outline: 'hover:bg-inverted/10',
              subtle: 'hover:bg-inverted/10',
              soft: 'hover:bg-inverted/10 focus:bg-inverted/10',
              ghost: 'hover:bg-inverted/10 focus:bg-inverted/10',
            },
          },
          compoundVariants: [
            { class: { item: 'data-highlighted:not-data-disabled:before:bg-inverted/10' } },
          ],
        },
        inputMenu: {
          variants: {
            variant: {
              outline: 'hover:bg-inverted/10',
              subtle: 'hover:bg-inverted/10',
              soft: 'hover:bg-inverted/10 focus:bg-inverted/10',
              ghost: 'hover:bg-inverted/10 focus:bg-inverted/10',
            },
          },
          compoundVariants: [
            { class: { item: 'data-highlighted:not-data-disabled:before:bg-inverted/10' } },
          ],
        },
        listbox: {
          compoundVariants: [
            { class: { item: 'data-highlighted:not-data-disabled:before:bg-inverted/10' } },
          ],
        },
        dropdownMenu: {
          variants: {
            active: {
              false: {
                item: 'data-highlighted:before:bg-inverted/10 data-[state=open]:before:bg-inverted/10',
              },
            },
          },
          compoundVariants: [{ active: true, class: { item: 'before:bg-inverted/10' } }],
        },
        contextMenu: {
          variants: {
            active: {
              false: {
                item: 'data-highlighted:before:bg-inverted/10 data-[state=open]:before:bg-inverted/10',
              },
            },
          },
          compoundVariants: [{ active: true, class: { item: 'before:bg-inverted/10' } }],
        },
        tree: {
          compoundVariants: [
            { selected: false, disabled: false, class: { link: 'hover:before:bg-inverted/10' } },
            { selected: true, class: { link: 'before:bg-inverted/10' } },
          ],
        },
        // One modal geometry: centred in the unobstructed frame (window controls, visual
        // viewport, safe areas); dialogs choose only --dialog-width.
        modal: {
          slots: {
            overlay: 'canvas-modal-overlay',
            content: 'canvas-modal-content',
            title: 'text-base',
            footer: 'justify-end',
          },
          compoundVariants: [
            {
              scrollable: false,
              fullscreen: false,
              class: {
                content:
                  'w-[min(var(--dialog-width,32rem),calc(var(--dialog-frame-width,100vw)-1.5rem))] max-w-none left-[var(--dialog-center-x,50%)] top-[var(--dialog-center-y,50%)] max-h-[calc(var(--dialog-frame-height,100dvh)-1.5rem)] sm:max-h-[calc(var(--dialog-frame-height,100dvh)-1.5rem)]',
              },
            },
          ],
        },
        toast: {
          slots: {
            title: '[overflow-wrap:anywhere]',
            description: 'whitespace-pre-line [overflow-wrap:anywhere]',
            actions: 'flex-wrap',
          },
        },
        toaster: { slots: { viewport: 'm-0 p-0 list-none' } },
      },
    }),
  ],
  build: {
    outDir: '../dist/web',
    emptyOutDir: true,
    rolldownOptions: {
      output: {
        comments: { legal: true },
        entryFileNames: 'assets/[name]-[hash:12].js',
        assetFileNames: (asset) =>
          asset.names.some((name) => name.endsWith('.css'))
            ? 'assets/[name]-[hash:12][extname]'
            : 'assets/[name]-[hash][extname]',
        // Fetch syntax grammars and Office renderers only when first used. Subdirectories
        // stay out of the shell precache, which takes only `assets/*.js` at the top level.
        chunkFileNames: (chunk) =>
          chunk.moduleIds.some(
            (id) => id.endsWith('?raw') && /\/(?:@vue-office|vue-demi|vue)\//u.test(id),
          )
            ? 'assets/office-preview/[name]-[hash].js'
            : chunk.moduleIds.some((id) => /\/@shikijs\/langs\/|\/shiki\/dist\/langs\//u.test(id))
              ? 'assets/code-preview/[name]-[hash].js'
              : 'assets/[name]-[hash:12].js',
      },
    },
  },
  server: {
    host: '127.0.0.1',
    proxy: {
      '/api': { target: 'http://127.0.0.1:3010', ws: true },
    },
  },
})
