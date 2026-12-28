import { execFileSync } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import subsetFont from 'subset-font'
import { MAPLE_SLICES, MAPLE_STYLES } from '../web/src/utils/settings/font-catalog.ts'

// Splits the four full Maple WOFF2 files into the text, icon and CJK slices the app loads.
// HarfBuzz subsets text and icons; fontTools subsets CJK (the JavaScript WOFF2 encoder fails on
// it) and verifies every style: character coverage, widths and character-variant features.
const here = dirname(fileURLToPath(import.meta.url))
const [source, target = fileURLToPath(new URL('../web/src/assets/fonts/maple', import.meta.url))] =
  process.argv.slice(2)
if (!source) {
  console.error('usage: node scripts/split-fonts.ts <source-dir> [<output-dir>]')
  process.exit(1)
}

/** Every code point of a CSS unicode-range list, except UTF-16 surrogates. */
function sliceCharacters(unicodeRange: string): string {
  let characters = ''
  for (const part of unicodeRange.split(',')) {
    const [first, last = first] = part.trim().replace(/^U\+/i, '').split('-')
    for (let code = Number.parseInt(first!, 16); code <= Number.parseInt(last, 16); code++) {
      if (code < 0xd800 || code > 0xdfff) characters += String.fromCodePoint(code)
    }
  }
  return characters
}

const sourceDirectory = resolve(source)
const targetDirectory = resolve(target)
await mkdir(targetDirectory, { recursive: true })
const characters = new Map(
  MAPLE_SLICES.map((slice) => [slice.suffix, sliceCharacters(slice.unicodeRange)]),
)
for (const style of MAPLE_STYLES) {
  const font = await readFile(join(sourceDirectory, `${style.name}.woff2`))
  for (const slice of MAPLE_SLICES) {
    if (slice.suffix === 'cjk') continue
    const file = join(targetDirectory, `${style.name}-${slice.suffix}.woff2`)
    const subset = await subsetFont(font, characters.get(slice.suffix)!, { targetFormat: 'woff2' })
    await writeFile(file, subset)
    console.log(`${relative(process.cwd(), file)}: ${subset.length} bytes`)
  }
}
execFileSync(
  process.env.PYTHON ?? 'python3',
  [
    join(here, 'split-fonts.py'),
    sourceDirectory,
    targetDirectory,
    JSON.stringify({ styles: MAPLE_STYLES, slices: MAPLE_SLICES }),
  ],
  { stdio: 'inherit' },
)
