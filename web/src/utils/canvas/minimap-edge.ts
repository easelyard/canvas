import type { Dimensions, Rect } from '@vue-flow/core'

/**
 * The CSS mask that points from the edge of the minimap to a region outside it. A region that covers
 * the whole map dims all of its edge; one that is partly in view needs no pointer.
 */
export function minimapEdge(viewBox: Rect, map: Dimensions, region: Rect) {
  // The SVG centers its viewBox, leaving extra space on the longer axis.
  const scale = Math.max(viewBox.width / map.width, viewBox.height / map.height)
  const width = map.width * scale,
    height = map.height * scale
  const left = region.x - viewBox.x - (viewBox.width - width) / 2,
    top = region.y - viewBox.y - (viewBox.height - height) / 2
  const right = left + region.width,
    bottom = top + region.height
  if (left <= 0 && top <= 0 && right >= width && bottom >= height)
    return 'linear-gradient(#0006, #0006)'
  if (left < width && top < height && right > 0 && bottom > 0) return ''
  // Project the direction onto the nearest edge. One gradient wraps both sides of a corner.
  const dx = (left + right) / 2 / width - 0.5,
    dy = (top + bottom) / 2 / height - 0.5
  const k = 50 / Math.max(Math.abs(dx), Math.abs(dy))
  return `radial-gradient(ellipse 28% 42% at ${50 + k * dx}% ${50 + k * dy}%, black, transparent)`
}
