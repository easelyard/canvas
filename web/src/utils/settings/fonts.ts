import type { ContentFontSettings } from '../../../../shared/settings.ts'
import { FONT_CACHE_NAME, cachedFont } from '../pwa-routes.ts'
import { FONT_CATALOG, fontChain, fontFeatures, quoteFamily } from './font-catalog.ts'
import { createFontLoader, type FontLoadProgress } from './font-loading.ts'
import { t } from '../../plugins/i18n.ts'

export interface FontPresentation {
  family: string
  features: string
}

const WARM_STORAGE_KEY = 'canvas:warm-fonts'
const WARM_STORAGE_LIMIT = 16

const fontUrls = import.meta.glob<string>('../../assets/fonts/**/*.woff2', {
  eager: true,
  query: '?url',
  import: 'default',
})
let loader: ReturnType<typeof createFontLoader> | undefined

function resolvedFontUrl(url: string): URL | undefined {
  if (typeof location === 'undefined') return undefined
  try {
    return new URL(url, location.href)
  } catch {
    return undefined
  }
}

function isProductionFontUrl(url: string): URL | undefined {
  const parsed = resolvedFontUrl(url)
  if (!parsed) return undefined
  const sameOrigin = parsed.origin === location.origin
  return cachedFont({ request: { destination: 'font' }, url: parsed, sameOrigin })
    ? parsed
    : undefined
}

function readWarmStorage(): string[] {
  try {
    const raw = localStorage.getItem(WARM_STORAGE_KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : []
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === 'string')
      : []
  } catch {
    return []
  }
}

function writeWarmStorage(entries: string[]) {
  try {
    localStorage.setItem(WARM_STORAGE_KEY, JSON.stringify(entries.slice(-WARM_STORAGE_LIMIT)))
  } catch {
    /* Storage may be unavailable in private browsing or restricted contexts. */
  }
}

function createFontCacheHooks() {
  return {
    isCached(url: string): boolean | Promise<boolean> {
      const parsed = isProductionFontUrl(url)
      if (!parsed) return false
      if (typeof caches !== 'undefined') {
        // Require an active SW controller so Ctrl+Shift+R hard reloads never falsely skip progress.
        if (!navigator.serviceWorker?.controller) return false
        return caches
          .open(FONT_CACHE_NAME)
          .then((cache) => cache.match(parsed.href))
          .then(Boolean, () => false)
      }
      // Plain HTTP LAN deployments lack Cache Storage; use a bounded pathname hint evicted on error.
      return readWarmStorage().includes(parsed.pathname)
    },
    onDownload(url: string, blob: Blob) {
      const parsed = isProductionFontUrl(url)
      if (!parsed) return
      if (typeof caches !== 'undefined') {
        // On Visit #1 (before SW claims control), seed Cache Storage with immutable headers so
        // Visit #2 hits the warm URL path immediately and Visit #3+ hits Blink MemoryCache.
        if (!navigator.serviceWorker?.controller) {
          void caches
            .open(FONT_CACHE_NAME)
            .then((cache) =>
              cache.put(
                parsed.href,
                new Response(blob, {
                  status: 200,
                  headers: {
                    'Content-Type': 'font/woff2',
                    'Cache-Control': 'public, max-age=31536000, immutable',
                    Date: new Date().toUTCString(),
                  },
                }),
              ),
            )
            .catch(() => {})
        }
        return
      }
      const next = readWarmStorage().filter((item) => item !== parsed.pathname)
      next.push(parsed.pathname)
      writeWarmStorage(next)
    },
    onEvict(url: string) {
      const parsed = resolvedFontUrl(url)
      if (!parsed || typeof caches !== 'undefined') return
      writeWarmStorage(readWarmStorage().filter((item) => item !== parsed.pathname))
    },
  }
}

function fontLoader() {
  if (typeof document === 'undefined' || !document.fonts) return undefined
  loader ||= createFontLoader({
    fonts: document.fonts,
    url: (file) => fontUrls[`../../assets/fonts/${file}`],
    timeoutError: () => new Error(t('common.fontTimeout')),
    ...createFontCacheHooks(),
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

export async function isBundledFontWarm(family: string): Promise<boolean> {
  const activeLoader = fontLoader()
  if (!activeLoader) return true
  const resolved = fontChain({ stack: [{ family }], ligatures: false })[0]
  if (!resolved?.bundled) return true
  return activeLoader.isWarm(resolved)
}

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
