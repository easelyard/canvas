import type { CellFont } from './cell-font.ts'
import { columnEdge } from './cell-metrics.ts'
import type { RowPlan } from './cell-rows.ts'
import { BACKGROUND } from './cell-style.ts'

/**
 * A row's background: bands from top to bottom, each one gradient with hard stops and each
 * running on under the next. Every pixel is exactly one colour, or on a band's edge two.
 */
export function rowBackground(
  { fills, tiles }: Pick<RowPlan, 'fills' | 'tiles'>,
  font: CellFont,
  base = BACKGROUND,
): string {
  if (!tiles.length && !fills.some((fill) => fill.colour)) return ''
  const edge = (column: number) => columnEdge(column, font)
  const height = Math.round(font.height * font.ratio)
  const cuts = [0, ...tiles.flatMap((tile) => [tile.y0, tile.y1])].filter((y) => y < height)
  const tops = [...new Set(cuts)].sort((a, b) => a - b)
  const bands = tops.map((top, index) => {
    const bottom = tops[index + 1] ?? Infinity
    const inBand = tiles.filter((tile) => tile.y0 <= top && tile.y1 >= bottom)
    // [where it ends in layout units, colour], left to right.
    const spans: [number, string][] = []
    const span = (end: number, colour: string) => {
      const last = spans.at(-1)
      if (last?.[1] === colour) last[0] = end
      else if (!last || end > last[0]) spans.push([end, colour])
    }
    let next = 0
    fills.forEach((fill, at) => {
      const end = at + 1 < fills.length ? edge(fills[at + 1]!.column) : Infinity
      for (; next < inBand.length && edge(inBand[next]!.column) < end; next++) {
        const tile = inBand[next]!
        const start = edge(tile.column)
        span(start + tile.x0 * 64, fill.colour || base)
        span(Math.min(start + tile.x1 * 64, edge(tile.column + 1)), tile.colour)
      }
      span(end, fill.colour || base)
    })
    const stops = spans.map(([end, colour], at) =>
      at === spans.length - 1
        ? `${colour} 0`
        : `${colour} ${at ? '0 ' : ''}${+(end / font.units).toFixed(4)}px`,
    )
    const image = spans.length > 1 ? `to right,${stops.join(',')}` : `${spans[0]![1]} 0 0`
    return `linear-gradient(${image})${top ? ` 0 ${top / font.ratio}px no-repeat` : ''}`
  })
  // The first layer listed is painted last.
  return bands.reverse().join(',')
}
