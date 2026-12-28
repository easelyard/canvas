// Pane rows as the text they were before a program wrapped them.
import type { ContentPane, TextWidth } from './screen.ts'

/** The rows of one column of text: the whole pane, or one column of a table. */
interface Lane {
  rows: string[]
  columns: number
}

const border = /[│┃║]/u
const fileName = /\.\p{N}*\p{L}[\p{L}\p{N}_-]{0,15}[,;:]?$/u
const newItem = /^(?:[/~@]|--|\.{1,2}[/\\]|[a-z]:[/\\]|[a-z][a-z\d+.-]*:\/\/|\d{1,4}[.)]$)/iu

/** Splits rows at table borders; rows whose borders line up share their lanes. */
function lanes(pane: ContentPane, width: TextWidth): Lane[] {
  const result: Lane[] = []
  let shape: string | undefined,
    current: Lane[] = []
  for (const line of pane.lines) {
    const separator = border.exec(line)?.[0] ?? (/^\s*\|.*\|\s*$/u.test(line) ? '|' : undefined)
    const cells = separator ? line.split(separator) : [line]
    const widths = cells.map((cell) => (separator ? width(cell) : 0))
    const found = `${separator}${widths.slice(0, -1).join()}`
    if (found !== shape) {
      shape = found
      // The last cell may have no border after it: the pane ends it.
      let left = pane.columns
      current = widths.map((cell, i) => {
        const columns = i < widths.length - 1 ? cell : left
        left -= cell + 1
        return { rows: [], columns }
      })
      result.push(...current)
    }
    for (const [i, cell] of cells.entries()) current[i]!.rows.push(cell.trimEnd())
  }
  return result
}

/** Whether a program may have wrapped one text over these rows; `widest` is its widest row so far. */
function continues(row: string, next: string, widest: number, lane: Lane, width: TextWidth) {
  const used = width(row)
  // A row wider than the pane was wrapped by the terminal, and is whole.
  if (used > lane.columns) return false
  const tail = /\S+$/u.exec(row)?.[0],
    text = unquoted(next),
    head = /^\S+/u.exec(text)?.[0]
  if (!tail || !head) return false
  const full = used >= lane.columns - 1
  if (
    !full &&
    (!/[\p{L}\p{N}]/u.test(head) ||
      newItem.test(head) ||
      (fileName.test(tail) && fileName.test(head)))
  )
    return false
  // Wrapped text moves on only when its next piece does not fit, or hangs below its start.
  const piece = /^-?[^\s/\\-]*[/\\-]?/u.exec(text)![0]
  const indent = next.length - text.length
  return (
    used + width(piece) > Math.max(widest, width(next)) ||
    (indent > 0 && indent === width(row.slice(0, -tail.length)))
  )
}

const unquoted = (row: string) => row.replace(/^\s*(?:>\s*)*/u, '')

/**
 * The texts a pane shows, top to bottom. A line break within a text is one that wrapping may have
 * made; indentation and quote marks before a row are gone.
 */
export function paneTexts(pane: ContentPane, width: TextWidth): string[] {
  return lanes(pane, width).flatMap((lane) => {
    const texts: string[] = []
    let widest = 0
    for (const [i, row] of lane.rows.entries()) {
      const previous = lane.rows[i - 1] ?? '',
        text = unquoted(row)
      widest = Math.max(widest, width(previous))
      if (continues(previous, row, widest, lane, width)) texts[texts.length - 1] += `\n${text}`
      else {
        texts.push(text)
        widest = 0
      }
    }
    return texts.filter(Boolean)
  })
}
