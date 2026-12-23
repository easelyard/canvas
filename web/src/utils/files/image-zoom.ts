/** The geometry of a picture shown in a frame: its scale, and how far its centre is moved. */
export interface Point {
  x: number
  y: number
}
export interface Size {
  width: number
  height: number
}

export const maximumScale = 8

/** The scales with a name. A small picture opens at its own size; fit and cover may enlarge it. */
export function presetScales(picture: Size, frame: Size) {
  const width = frame.width / picture.width
  const height = frame.height / picture.height
  const fit = Math.min(maximumScale, width, height)
  return {
    auto: Math.min(1, fit),
    fit,
    cover: Math.min(maximumScale, Math.max(width, height)),
    actual: 1,
  }
}

/** The nearest pan that leaves no gap beside a picture larger than its frame. */
export function clampPan(pan: Point, picture: Size, frame: Size, scale: number): Point {
  const x = Math.max(0, (picture.width * scale - frame.width) / 2)
  const y = Math.max(0, (picture.height * scale - frame.height) / 2)
  return { x: Math.min(x, Math.max(-x, pan.x)), y: Math.min(y, Math.max(-y, pan.y)) }
}

/** The pan after scaling by `ratio`, with the picture's point under `from` now under `to`. */
export const zoomPan = (pan: Point, ratio: number, from: Point, to = from): Point => ({
  x: to.x - (from.x - pan.x) * ratio,
  y: to.y - (from.y - pan.y) * ratio,
})
