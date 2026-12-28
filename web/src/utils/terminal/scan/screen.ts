// What each pane of a mirrored window shows, read from the cells the browser paints.
import { ATTR, DEFAULT_COLOUR, type CellMirror } from '../../../../../shared/cell-wire.ts'
import type { PaneMap, PaneMapPane } from '../../../../../shared/window-content.ts'

/** The number of terminal cells a text takes. */
export type TextWidth = (text: string) => number

export interface ContentPane {
  id: string
  name: string
  cwd?: string
  columns: number
  /** The rows, with those the terminal itself wrapped joined again. */
  lines: string[]
  /** Runs in one colour that hold spaces: a name's colour may be all that shows where it ends. */
  coloured: string[]
  /** OSC 8 hyperlinks. */
  links: Array<{ label: string; url: string }>
}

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
  const wrapped = new Set(pane.wrapped)
  const covered = (row: number, column: number) =>
    !!pane.covered?.some(([y, from, to]) => y === row && column >= from && column < to)
  const lines: string[] = [],
    links: ContentPane['links'] = [],
    coloured: string[] = []
  for (let row = 0; row < rect.height && rect.y + row < mirror.rows; row++) {
    const cells = rowCells(mirror, rect.y + row)
    let line = '',
      link: { label: string; url: string } | undefined
    let run = { colour: 0, text: '' }
    const runs = [run]
    for (let x = rect.x; x < Math.min(mirror.cols, rect.x + rect.width); x++) {
      const found = cells[x]
      if (found === null) continue
      const cell = !found || covered(row, x - rect.x) ? blank : found
      const text = cell.concealed ? ' '.repeat(cell.width) : clean(cell.text) || ' '
      const url = cell.concealed ? '' : cell.link
      line += text
      const colour = cell.concealed || url ? 0 : cell.colour
      if (run.colour !== colour) runs.push((run = { colour, text: '' }))
      run.text += text
      if (url && url === link?.url) link.label += text
      else {
        if (link) links.push(link)
        link = url ? { label: text, url } : undefined
      }
    }
    if (link) links.push(link)
    for (const { colour, text } of runs)
      if (colour && /\S\s+\S/u.test(text)) coloured.push(text.trim())
    const text = wrapped.has(row + 1) ? line : line.trimEnd()
    if (lines.length && wrapped.has(row)) lines[lines.length - 1] += text
    else lines.push(text)
  }
  return {
    id: pane.id,
    name: pane.name,
    columns: rect.width,
    ...(pane.cwd ? { cwd: pane.cwd } : {}),
    lines,
    links,
    coloured,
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
    if (/^[ -~]*$/u.test(text)) return text.length
    let width = 0
    for (const { segment } of graphemes.segment(text)) width += wide.has(segment) ? 2 : 1
    return width
  }
}
