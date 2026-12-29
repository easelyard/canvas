import type { ContentFontSettings } from '../../../../shared/settings.ts'

export interface ContentFontFace {
  file: string
  weight: string
  style: 'normal' | 'italic'
  /** Exact file size in bytes so download totals are known immediately. */
  bytes: number
}
export interface ContentFontCatalogEntry {
  family: string
  cssFamily: string
  /** Native half-width advance divided by units per em, not average glyph width. */
  latinAdvance: number
  faces: readonly ContentFontFace[]
  /** OpenType features that give the family its chosen design. */
  features?: string
}

/** The four static styles every Maple family ships. */
const MAPLE_FACES: readonly ContentFontFace[] = [
  { file: 'maple/regular.woff2', weight: '400', style: 'normal', bytes: 6_253_768 },
  { file: 'maple/bold.woff2', weight: '700', style: 'normal', bytes: 6_369_300 },
  { file: 'maple/italic.woff2', weight: '400', style: 'italic', bytes: 6_747_752 },
  { file: 'maple/bold-italic.woff2', weight: '700', style: 'italic', bytes: 6_818_444 },
]

/** Character variants that turn Maple's base forms into the Normal design. */
const MAPLE_NORMAL_FEATURES =
  '"cv01" 1, "cv02" 1, "cv61" 1, "cv62" 1, "cv33" 1, "cv34" 1, "cv35" 1, "cv36" 1'

/** CSS font-feature-settings: the ligature switch, followed by the family's own features. */
export function fontFeatures(ligatures: boolean, features?: string): string {
  const settings = ligatures ? '"calt" 1, "liga" 1' : '"calt" 0, "liga" 0, "dlig" 0'
  return features ? `${settings}, ${features}` : settings
}

/** One catalog supplies the font picker, asset declarations and terminal metrics. */
export const FONT_CATALOG: readonly ContentFontCatalogEntry[] = [
  {
    family: 'Maple Mono NF CN',
    cssFamily: 'Canvas Maple Mono NF CN',
    latinAdvance: 600 / 1000,
    faces: MAPLE_FACES,
  },
  {
    family: 'Maple Mono Normal NF CN',
    cssFamily: 'Canvas Maple Mono NF CN',
    latinAdvance: 600 / 1000,
    faces: MAPLE_FACES,
    features: MAPLE_NORMAL_FEATURES,
  },
  {
    family: 'Cascadia Code PL',
    cssFamily: 'Canvas Cascadia Code PL',
    latinAdvance: 1200 / 2048,
    faces: [
      { file: 'cascadia/regular.woff2', weight: '200 700', style: 'normal', bytes: 230_784 },
      { file: 'cascadia/italic.woff2', weight: '200 700', style: 'italic', bytes: 171_768 },
    ],
  },
]
const catalog = new Map(FONT_CATALOG.map((font) => [font.family.toLowerCase(), font]))
const genericFamilies = new Set([
  'serif',
  'sans-serif',
  'monospace',
  'cursive',
  'fantasy',
  'system-ui',
  'ui-serif',
  'ui-sans-serif',
  'ui-monospace',
  'ui-rounded',
  'emoji',
  'math',
  'fangsong',
])

export function quoteFamily(name: string): string {
  return genericFamilies.has(name.toLowerCase())
    ? name.toLowerCase()
    : `"${name
        .replace(/\\/g, '\\\\')
        .replace(/"/g, '\\"')
        .replace(/[\x00-\x1f\x7f]/g, (character) => `\\${character.charCodeAt(0).toString(16)} `)}"`
}

export interface ResolvedFont {
  family: string
  bundled?: ContentFontCatalogEntry
  sizeAdjust?: string
}

function resolveFont(bundled: ContentFontCatalogEntry, primaryAdvance?: number): ResolvedFont {
  const scale = primaryAdvance ? primaryAdvance / bundled.latinAdvance : 1
  return {
    family: bundled.cssFamily + (scale !== 1 ? ` @${scale.toFixed(8)}` : ''),
    bundled,
    ...(scale !== 1 ? { sizeAdjust: `${scale * 100}%` } : {}),
  }
}

export function fontChain(settings: ContentFontSettings): ResolvedFont[] {
  const seen = new Set<string>()
  const primaryAdvance = catalog.get(
    settings.stack[0]?.family.trim().toLowerCase() || '',
  )?.latinAdvance
  return settings.stack.flatMap((entry) => {
    const name = entry.family.trim()
    const bundled = catalog.get(name.toLowerCase())
    // Unknown local fonts retain native metrics; their advance is not guessed.
    const font = bundled ? resolveFont(bundled, primaryAdvance) : { family: name }
    const identity = font.family.toLowerCase()
    if (!name || seen.has(identity)) return []
    seen.add(identity)
    return [font]
  })
}
