export interface CardBounds {
  id: string
  x: number
  y: number
  width: number
  height: number
}

/** Resize libraries may measure integer offsets; preserve our exact CSS origin. */
export function resizeFromDelta(origin: CardBounds, from: CardBounds, to: CardBounds): CardBounds {
  return {
    id: origin.id,
    x: origin.x + (to.x - from.x),
    y: origin.y + (to.y - from.y),
    width: origin.width + (to.width - from.width),
    height: origin.height + (to.height - from.height),
  }
}

const axisGap = (aStart: number, aSize: number, bStart: number, bSize: number) =>
  Math.max(0, bStart - (aStart + aSize), aStart - (bStart + bSize))

/**
 * Snap to one monotonic lattice: peer stops supersede nearby grid lines within
 * half a grid step so off-grid card dimensions never leave a tiny detent or
 * backward jump beside the grid.
 */
function snapCoordinate(
  value: number,
  targets: readonly number[],
  grid: number,
  min = -Infinity,
  max = Infinity,
) {
  const clamped = Math.max(min, Math.min(max, value))
  const spacing = grid / 2 - 1e-6
  const stops: number[] = []
  for (const target of targets) {
    if (target < min || target > max) continue
    if (stops.some((stop) => Math.abs(stop - target) < spacing)) continue
    stops.push(target)
  }
  const base = Math.floor(clamped / grid) * grid
  for (const line of [base, base + grid]) {
    if (stops.every((stop) => Math.abs(stop - line) >= spacing)) stops.push(line)
  }
  let best = stops[0]!
  let bestDelta = Math.abs(best - clamped)
  for (let i = 1; i < stops.length; i++) {
    const candidate = stops[i]!
    const delta = Math.abs(candidate - clamped)
    if (delta < bestDelta || (delta === bestDelta && candidate > best)) {
      best = candidate
      bestDelta = delta
    }
  }
  return Math.max(min, Math.min(max, best))
}

function orderByCrossAxis(
  reference: CardBounds,
  peers: readonly CardBounds[],
  cross: 'x' | 'y',
  crossExtent: 'width' | 'height',
) {
  return [...peers].sort(
    (a, b) =>
      axisGap(reference[cross], reference[crossExtent], a[cross], a[crossExtent]) -
        axisGap(reference[cross], reference[crossExtent], b[cross], b[crossExtent]) ||
      Math.abs(a[cross] - reference[cross]) - Math.abs(b[cross] - reference[cross]),
  )
}

/** Native terminal dimensions can be fractional and need not match the lattice. */
export function snapCardPosition(card: CardBounds, others: readonly CardBounds[], grid = 24) {
  const peers = others.filter((other) => other.id !== card.id)
  const axis = (
    position: 'x' | 'y',
    extent: 'width' | 'height',
    cross: 'x' | 'y',
    crossExtent: 'width' | 'height',
  ) =>
    snapCoordinate(
      card[position],
      orderByCrossAxis(card, peers, cross, crossExtent).flatMap((other) => [
        other[position],
        other[position] + other[extent],
        other[position] - card[extent],
        other[position] + other[extent] - card[extent],
      ]),
      grid,
    )
  return { x: axis('x', 'width', 'y', 'height'), y: axis('y', 'height', 'x', 'width') }
}

/** Move only the dragged edges; the opposite edges stay fixed, including limits. */
export function snapCardResize(
  origin: CardBounds,
  current: CardBounds,
  others: readonly CardBounds[],
  minimum: { width: number; height: number },
  grid = 24,
): CardBounds {
  const result = { ...current }
  const peers = others.filter((other) => other.id !== origin.id)
  for (const [position, extent, cross, crossExtent, maximum] of [
    ['x', 'width', 'y', 'height', 4000],
    ['y', 'height', 'x', 'width', 3000],
  ] as const) {
    if (current[position] === origin[position] && current[extent] === origin[extent]) continue
    const leading = current[position] !== origin[position]
    const anchor = leading ? origin[position] + origin[extent] : origin[position]
    const edge = leading ? current[position] : current[position] + current[extent]
    const targets = orderByCrossAxis(current, peers, cross, crossExtent).flatMap((other) => [
      other[position],
      other[position] + other[extent],
    ])
    const snapped = snapCoordinate(
      edge,
      targets,
      grid,
      leading ? anchor - maximum : anchor + minimum[extent],
      leading ? anchor - minimum[extent] : anchor + maximum,
    )
    result[position] = leading ? snapped : anchor
    result[extent] = Math.abs(snapped - anchor)
  }
  return result
}
