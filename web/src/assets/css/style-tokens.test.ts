import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { cssColour, terminalThemes } from '../../../../shared/terminal-theme.ts'

// Shared colours, type sizes, radii, shadows and durations come from ui.css.
// SVG image data and terminal palettes carry their own colours.
const connection = path.resolve(import.meta.dirname, '../..')
const project = path.resolve(import.meta.dirname, '../../../..')
const tokens = 'assets/css/ui.css'
// A deliberately loud test pattern for the viewport diagnostics.
const exempt = new Set(['components/settings/ViewportDiagnostics.vue'])
const read = (file: string) => readFileSync(path.join(connection, file), 'utf8')

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const file = path.join(dir, name)
    return statSync(file).isDirectory() ? files(file) : /\.(css|vue)$/.test(name) ? [file] : []
  })
}
const relative = (file: string) => path.relative(connection, file).split(path.sep).join('/')

interface Declaration {
  file: string
  selector: string
  property: string
  value: string
}

function declarations(file: string, css: string): Declaration[] {
  const found: Declaration[] = []
  let selector = ''
  for (const match of css
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .matchAll(/([^{};]+)\{|([a-z-]+)\s*:\s*([^;{}]+)(?:;|(?=\}))/g)) {
    if (match[1] !== undefined) selector = match[1].trim()
    else found.push({ file, selector, property: match[2]!, value: match[3]!.trim() })
  }
  return found
}

const sheets = files(connection).flatMap((file) => {
  const name = relative(file)
  if (name === tokens || exempt.has(name)) return []
  const text = readFileSync(file, 'utf8')
  const styles = file.endsWith('.vue')
    ? [...text.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((match) => match[1]!)
    : [text]
  return styles.flatMap((css) => declarations(name, css))
})
const templates = files(connection)
  .filter((file) => file.endsWith('.vue'))
  .map((file) => ({
    file: relative(file),
    // Markup only: colours in <script> are data (status, file type) or image pixels (QR, icons).
    text: readFileSync(file, 'utf8').match(/<template[^>]*>([\s\S]*)<\/template>/)?.[1] ?? '',
  }))
const where = (item: Declaration) => `${item.file} ${item.selector} { ${item.property}: ${item.value} }`
const lines = (pattern: RegExp) =>
  templates.flatMap(({ file, text }) =>
    text
      .split('\n')
      .filter((line) => pattern.test(line))
      .map((line) => `${file}: ${line.trim()}`),
  )

const named =
  /\b(?:white|black|silver|gr[ae]y|red|maroon|orange|yellow|olive|lime|green|teal|aqua|cyan|blue|navy|purple|fuchsia|magenta|pink)\b/i
const colourProperty = /^(?:color|background(?:-color)?|border(?:-[a-z]+)*|outline(?:-color)?|fill|stroke|box-shadow|text-decoration(?:-color)?|caret-color|accent-color|scrollbar-color|--[a-z-]+)$/

test('stylesheets take colours from tokens', () => {
  const raw = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab|lab|lch|hwb|color)\(\s*[\d.a-z]/i
  const found = sheets.filter(
    (item) =>
      raw.test(item.value.replace(/\bcolor-mix\(/g, '')) ||
      (colourProperty.test(item.property) && named.test(item.value.replace(/var\([^)]*\)/g, ''))),
  )
  assert.deepEqual(found.map(where), [])
})

test('type sizes are tokens, apart from fluid key labels', () => {
  const literal = sheets.filter(
    (item) =>
      (item.property === 'font-size' || item.property === 'font') &&
      /\d(px|rem|em)\b/.test(item.value.replace(/clamp\([^)]*\)/g, '')) &&
      !/^0?\.\d+em$/.test(item.value),
  )
  assert.deepEqual(literal.map(where), [])
})

test('corner radii come from the shared radius', () => {
  const literal = sheets.filter(
    (item) =>
      /radius$/.test(item.property) &&
      item.value.split(/\s+/).some((part) => /^\d*\.?\d+px$/.test(part) && part !== '0px' && part !== '999px'),
  )
  assert.deepEqual(literal.map(where), [])
})

// State changes share one duration; keyframe animations (blink, breathing, canvas morph) keep
// their own choreographed timing.
test('transitions share one duration', () => {
  const duration = /(?<![\w.-])(\d*\.?\d+)m?s\b/g
  const literal = sheets.filter(
    (item) =>
      /^transition/.test(item.property) &&
      [...item.value.matchAll(duration)].some((match) => Number(match[1]) !== 0),
  )
  assert.deepEqual(literal.map(where), [])
})

// An inset shadow moved off its box to draw a bar along one side is cut out by the same box
// shifted, and where a box edge falls between device pixels the two edges leave a faint line of
// the bar's colour across the whole box (GPU raster, a fractional scale or zoom). A bar is its own
// strip; an inset ring that offsets nothing (`inset 0 0 0 2px`) shares no edge and stays.
test('no inset shadow is offset to draw an edge', () => {
  const drawn = sheets.filter(
    (item) =>
      item.property === 'box-shadow' &&
      // Each shadow of the list: inset, and either of its first two lengths (the offsets) not 0.
      item.value.split(/,(?![^(]*\))/).some((shadow) => {
        const lengths = shadow.match(/(?<![\w.(-])-?\d*\.?\d+(?:px|em|rem)?\b/g) ?? []
        return /\binset\b/.test(shadow) && lengths.slice(0, 2).some((value) => parseFloat(value) !== 0)
      }),
  )
  assert.deepEqual(drawn.map(where), [])
})

test('templates use token utilities, not raw colours or arbitrary sizes', () => {
  const palette =
    /\b(?:text|bg|border|ring|fill|stroke|outline|divide|from|via|to|shadow|caret|accent|decoration)-(?:white|black|slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)\b/
  const arbitrary =
    /\b(?:text|bg|border|ring|fill|stroke|outline|from|via|to)-\[(?:#|rgb|oklch|\d+px)|\b(?:rounded|shadow|duration)-\[|\[--ui-[a-z-]+:#/
  const literal = /(?:rgba?|hsla?|oklch)\(\s*\d|["'`]#[0-9a-f]{3,8}["'`]/i
  assert.deepEqual(lines(palette), [])
  assert.deepEqual(lines(arbitrary), [])
  assert.deepEqual(lines(literal), [])
  assert.doesNotMatch(
    readFileSync(path.join(project, 'vite.config.ts'), 'utf8'),
    /#[0-9a-f]{3,8}\b/i,
    'the Nuxt UI theme in vite.config.ts takes colours from ui.css',
  )
})

test('the initial terminal background matches the shared default', () => {
  const background = read(tokens).match(/--terminal-bg: (#[0-9a-f]{6});/)?.[1]
  assert.equal(background, cssColour(terminalThemes.dark.background))
})
