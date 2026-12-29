import type { ContentFontSettings } from '../../../../shared/settings.ts'
import { FONT_CATALOG, fontChain, fontFeatures, quoteFamily } from './font-catalog.ts'
import { createFontLoader, type FontLoadProgress } from './font-loading.ts'
import { t } from '../../plugins/i18n.ts'

export interface FontPresentation {
  family: string
  features: string
}

const fontUrls = import.meta.glob<string>('../../assets/fonts/**/*.woff2', {
  eager: true,
  query: '?url',
  import: 'default',
})
let loader: ReturnType<typeof createFontLoader> | undefined

function fontLoader() {
  if (typeof document === 'undefined' || !document.fonts) return undefined
  loader ||= createFontLoader({
    fonts: document.fonts,
    url: (file) => fontUrls[`../../assets/fonts/${file}`],
    timeoutError: () => new Error(t('common.fontTimeout')),
  })
  return loader
}

export function shareContentFonts(target: FontFaceSet) {
  loader?.share(target)
}

export function buildFontPresentation(settings: ContentFontSettings): FontPresentation {
  const usable = fontChain(settings).filter((font) => !font.bundled || loader?.available(font))
  return {
    // A newly ready fallback changes the actual family chain, and with it the terminal's cell.
    family: usable.map((font) => quoteFamily(font.family)).join(', ') || 'monospace',
    features: fontFeatures(settings.ligatures, usable[0]?.bundled?.features),
  }
}

/** The default bundled font preloaded at startup (Maple Mono NF CN, 4 WOFF2 faces). */
export const DEFAULT_PRELOAD_FONT = FONT_CATALOG[0]!

export async function preloadBundledFont(
  family: string,
  onProgress?: (progress: FontLoadProgress) => void,
): Promise<void> {
  const activeLoader = fontLoader()
  if (!activeLoader) return
  const resolved = fontChain({ stack: [{ family }], ligatures: false })[0]
  if (!resolved?.bundled) return
  try {
    await activeLoader.load(resolved, onProgress)
  } catch (error) {
    throw error instanceof Error ? error : new Error(t('common.fontLoadFailed'))
  }
}

/** Keep native styles consistent; optional families never delay the primary font. */
export async function ensureContentFont(
  settings: ContentFontSettings,
  fallbackReady?: () => void,
): Promise<void> {
  const activeLoader = fontLoader()
  if (!activeLoader) return
  try {
    await activeLoader.prepare(fontChain(settings), fallbackReady)
  } catch (error) {
    throw error instanceof Error ? error : new Error(t('common.fontLoadFailed'))
  }
}
