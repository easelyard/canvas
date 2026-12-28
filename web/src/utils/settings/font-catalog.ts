import type { ContentFontSettings } from '../../../../shared/settings.ts'

export interface ContentFontFace {
  file: string
  weight: string
  style: 'normal' | 'italic'
  /** The characters this face draws; absent for a font that is one file. */
  unicodeRange?: string
  /** A slice fetched only when rendered text needs it. */
  onDemand?: true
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

export interface ContentFontSlice {
  suffix: string
  unicodeRange: string
  onDemand?: true
}

/** The four static styles every Maple family ships. */
export const MAPLE_STYLES = [
  { name: 'regular', weight: '400', style: 'normal' },
  { name: 'bold', weight: '700', style: 'normal' },
  { name: 'italic', weight: '400', style: 'italic' },
  { name: 'bold-italic', weight: '700', style: 'italic' },
] as const

/**
 * Maple's text, icon and CJK glyphs in separate WOFF2 slices: the text slice loads before content
 * renders, and the other two load only when rendered text falls in their range.
 */
export const MAPLE_SLICES: readonly ContentFontSlice[] = [
  { suffix: 'text', unicodeRange: 'U+0000-2E7F' },
  { suffix: 'icons', unicodeRange: 'U+E000-F8FF, U+1F000-1FFFF, U+F0000-10FFFF', onDemand: true },
  { suffix: 'cjk', unicodeRange: 'U+2E80-D7FF, U+F900-FFFF', onDemand: true },
]

/** Character variants that turn Maple's base forms into the Normal design. */
const MAPLE_NORMAL_FEATURES =
  '"cv01" 1, "cv02" 1, "cv61" 1, "cv62" 1, "cv33" 1, "cv34" 1, "cv35" 1, "cv36" 1'

function slicedFaces(directory: string): ContentFontFace[] {
  return MAPLE_STYLES.flatMap(({ name, weight, style }) =>
    MAPLE_SLICES.map((slice) => ({
      file: `${directory}/${name}-${slice.suffix}.woff2`,
      weight,
      style,
      unicodeRange: slice.unicodeRange,
      ...(slice.onDemand ? { onDemand: true as const } : {}),
    })),
  )
}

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
    faces: slicedFaces('maple'),
  },
  {
    family: 'Maple Mono Normal NF CN',
    cssFamily: 'Canvas Maple Mono Normal NF CN',
    latinAdvance: 600 / 1000,
    faces: slicedFaces('maple'),
    features: MAPLE_NORMAL_FEATURES,
  },
  {
    family: 'Cascadia Code PL',
    cssFamily: 'Canvas Cascadia Code PL',
    latinAdvance: 1200 / 2048,
    faces: [
      { file: 'cascadia/regular.woff2', weight: '200 700', style: 'normal' },
      { file: 'cascadia/italic.woff2', weight: '200 700', style: 'italic' },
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

/** Declarations are passive: neither unused families nor aliases are preloaded. */
export function contentFontCss(assetUrl: (file: string) => string): string {
  const advances = [...new Set(FONT_CATALOG.map((font) => font.latinAdvance))]
  return FONT_CATALOG.flatMap((font) =>
    advances.flatMap((advance) => {
      const resolved = resolveFont(font, advance)
      return font.faces.map(
        (face) =>
          `@font-face{font-family:${quoteFamily(resolved.family)};src:url(${JSON.stringify(assetUrl(face.file))}) format("woff2");font-weight:${face.weight};font-style:${face.style};font-display:swap;${face.unicodeRange ? `unicode-range:${face.unicodeRange};` : ''}${resolved.sizeAdjust ? `size-adjust:${resolved.sizeAdjust};` : ''}}`,
      )
    }),
  ).join('\n')
}
