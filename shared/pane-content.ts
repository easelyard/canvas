// What each pane of a mirrored window shows, read from the cells the browser paints.
import { ATTR, DEFAULT_COLOUR, type CellMirror } from './cell-wire.ts'
import type { TextWidth } from './content-candidates.ts'
import type { ContentPane, PaneMap, PaneMapPane } from './window-content.ts'

interface Cell {
  text: string
  width: number
  /** 0 for the default colour, else the colour plus one. */
  colour: number
  link: string
  concealed: boolean
}

const clean = (value: string) => value.replace(/[\x00-\x1f\x7f-\x9f]/gu, ' ')
const blank: Cell = { text: ' ', width: 1, colour: 0, link: '', concealed: false }

/** The cell that starts at each column of a row; the second column of a wide cell is null. */
function rowCells(mirror: CellMirror, y: number): Array<Cell | null> {
  const cells: Array<Cell | null> = []
  for (const run of mirror.lines[y] || []) {
    const style = mirror.styles[run.style]!
    const concealed = (style.attrs & ATTR.invisible) !== 0
    const link = style.link ? mirror.links[style.link - 1] || '' : ''
    const colour = style.fg === DEFAULT_COLOUR ? 0 : style.fg + 1
    const glyphs = typeof run.text === 'string' ? [...run.text] : run.text
    for (const glyph of glyphs) {
      cells.push({ text: glyph, width: run.wide ? 2 : 1, colour, link, concealed })
      if (run.wide) cells.push(null)
    }
  }
  return cells
}

function readPane(mirror: CellMirror, pane: PaneMapPane): ContentPane {
  const { rect } = pane
  const wrapped = pane.wrapped && new Set(pane.wrapped)
  const covered = (row: number, column: number) =>
    !!pane.covered?.some(([y, from, to]) => y === row && column >= from && column < to)
  const lines: string[] = [],
    links: ContentPane['links'] = [],
    coloredText: string[] = []
  let previous: { colour: number; index: number; row: number; joined: boolean } | undefined
  let coloredCharacters = 0
  for (let row = 0; row < rect.height && rect.y + row < mirror.rows; row++) {
    const y = rect.y + row,
      cells = rowCells(mirror, y)
    let line = '',
      link: { label: string; url: string } | undefined
    const runs: Array<{ colour: number; text: string; left: number; right: number }> = []
    let run: (typeof runs)[number] | undefined,
      firstInk = Infinity
    for (let x = rect.x; x < Math.min(mirror.cols, rect.x + rect.width); x++) {
      const found = cells[x]
      if (found === null) continue
      const cell = !found || covered(row, x - rect.x) ? blank : found
      const text = cell.concealed ? ' '.repeat(cell.width) : clean(cell.text) || ' '
      const url = cell.concealed ? '' : cell.link
      line += text
      const colour = cell.concealed || url ? 0 : cell.colour
      if (run?.colour !== colour) {
        run = { colour, text: '', left: Infinity, right: 0 }
        runs.push(run)
      }
      run.text += text
      if (text.trim()) {
        firstInk = Math.min(firstInk, x)
        run.left = Math.min(run.left, x)
        run.right = x + cell.width
      }
      if (url && url === link?.url) link.label += text
      else {
        if (link) links.push(link)
        link = url ? { label: text, url } : undefined
      }
    }
    if (link) links.push(link)
    const text = wrapped?.has(row + 1) ? line : line.trimEnd()
    if (lines.length && wrapped?.has(row)) lines[lines.length - 1] += text
    else lines.push(text)
    let next: typeof previous
    for (const part of runs) {
      const text = part.text.trim()
      if (
        !part.colour ||
        !text ||
        text.length > 8192 ||
        coloredText.length >= 200 ||
        coloredCharacters + text.length > 64 * 1024
      )
        continue
      let index = coloredText.push(text) - 1,
        joined = false
      coloredCharacters += text.length
      if (
        previous?.row === y - 1 &&
        previous.colour === part.colour &&
        part.left === firstInk &&
        coloredText.length < 200 &&
        coloredText[previous.index]!.length + text.length <= 8192 &&
        coloredCharacters +
          (previous.joined ? 0 : coloredText[previous.index]!.length) +
          text.length <=
          64 * 1024
      ) {
        if (previous.joined) {
          index = previous.index
          coloredText[index] += text
          coloredCharacters += text.length
        } else {
          index = coloredText.push(coloredText[previous.index]! + text) - 1
          coloredCharacters += coloredText[index]!.length
        }
        joined = true
      }
      if (part.right >= rect.x + rect.width - 1)
        next = { colour: part.colour, index, row: y, joined }
    }
    previous = next
  }
  const current = lines.map((line) => line.trim()).join('')
  const hints = wrapped ? coloredText.filter((text) => current.includes(text)) : coloredText
  return {
    id: pane.id,
    name: pane.name,
    columns: rect.width,
    ...(pane.cwd ? { cwd: pane.cwd } : {}),
    lines,
    links,
    ...(hints.length ? { coloredText: hints } : {}),
  }
}

/** Each pane's content, when the mirror shows the screen the map describes. */
export function paneContent(mirror: CellMirror, map: PaneMap): ContentPane[] | undefined {
  if (mirror.revision < 0 || mirror.cols !== map.cols || mirror.rows !== map.rows) return
  return map.panes.map((pane) => readPane(mirror, pane))
}

/** The panes' text, separated by blank lines, as a selection sheet shows it. */
export const windowText = (panes: ContentPane[]) =>
  panes
    .map((pane) => pane.lines.join('\n').trimEnd())
    .filter(Boolean)
    .join('\n\n')

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

/** Text widths as the server measured them: a glyph it sent as a wide cell takes two columns. */
export function mirrorTextWidth(mirror: CellMirror): TextWidth {
  const wide = new Set<string>()
  for (const runs of mirror.lines)
    for (const run of runs)
      if (run.wide)
        for (const glyph of typeof run.text === 'string' ? [...run.text] : run.text) wide.add(glyph)
  return (text) => {
    let width = 0
    for (const { segment } of graphemes.segment(text)) width += wide.has(segment) ? 2 : 1
    return width
  }
}
