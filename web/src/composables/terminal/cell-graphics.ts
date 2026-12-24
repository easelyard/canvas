import {
  CORE_CELL,
  type ImageLayer,
  type TerminalGraphics,
} from '../../../../shared/terminal-graphics.ts'
import type { CellFont } from '../../utils/terminal/cell-font.ts'
import { columnEdge, unitsToCss } from '../../utils/terminal/cell-metrics.ts'

function layer(name: ImageLayer) {
  const canvas = document.createElement('canvas')
  canvas.className = 'tg-images'
  canvas.dataset.layer = name
  canvas.width = canvas.height = 0
  canvas.setAttribute('aria-hidden', 'true')
  return canvas
}

/** The images on a screen of cells: one canvas for each place between background and text. */
export class CellGraphics {
  readonly layers: Record<ImageLayer, HTMLCanvasElement> = {
    below_background: layer('below_background'),
    below_text: layer('below_text'),
    above_text: layer('above_text'),
  }
  private placements: TerminalGraphics['placements'] = []
  private images = new Map<string, HTMLCanvasElement | HTMLImageElement>()
  /** What the canvases show; undefined once they are out of date. */
  private painted: { font: CellFont; cols: number; rows: number } | undefined
  private readonly decoded

  /** `decoded` hears that an image can be painted that could not be before. */
  constructor(decoded: () => void) {
    this.decoded = decoded
  }

  /** A closed document can leave its canvases with permanently lost 2D contexts. */
  resetLayers() {
    for (const name of Object.keys(this.layers) as ImageLayer[]) {
      const next = layer(name)
      this.layers[name].replaceWith(next)
      this.layers[name] = next
    }
    this.painted = undefined
  }

  /** Whether an image lies under the text, which then needs its backgrounds on layers too. */
  get layered() {
    return this.placements.some((placement) => placement.layer !== 'above_text')
  }

  set(graphics?: TerminalGraphics) {
    this.placements =
      graphics?.placements.toSorted((a, b) => a.z - b.z || a.imageNumber - b.imageNumber) ?? []
    const shown = new Set(this.placements.map((placement) => placement.imageId))
    for (const id of this.images.keys()) if (!shown.has(id)) this.images.delete(id)
    for (const image of graphics?.images ?? []) {
      if (image.format === 'png') {
        const png = new Image()
        png.onload = () => {
          if (this.images.get(image.id) !== png) return
          this.painted = undefined
          this.decoded()
        }
        png.src = 'data:image/png;base64,' + image.pixels
        this.images.set(image.id, png)
        continue
      }
      const canvas = document.createElement('canvas')
      canvas.width = image.width
      canvas.height = image.height
      const pixels = Uint8ClampedArray.from(atob(image.pixels), (value) => value.charCodeAt(0))
      canvas.getContext('2d')!.putImageData(new ImageData(pixels, image.width, image.height), 0, 0)
      this.images.set(image.id, canvas)
    }
    this.painted = undefined
  }

  /** Paints a screen of this size, unless the canvases show it already. */
  paint(font: CellFont, cols: number, rows: number) {
    const { painted } = this
    if (painted?.font === font && painted.cols === cols && painted.rows === rows) return
    this.painted = { font, cols, rows }
    const width = unitsToCss(columnEdge(cols, font), font.units)
    const height = rows * font.height
    for (const [layer, canvas] of Object.entries(this.layers)) {
      if (!this.placements.some((placement) => placement.layer === layer)) {
        if (canvas.width) canvas.width = canvas.height = 0
        continue
      }
      const pixelWidth = Math.ceil(width * font.ratio)
      const pixelHeight = Math.ceil(height * font.ratio)
      if (canvas.width !== pixelWidth) canvas.width = pixelWidth
      if (canvas.height !== pixelHeight) canvas.height = pixelHeight
      canvas.style.width = `${width}px`
      canvas.style.height = `${height}px`
      const context = canvas.getContext('2d')!
      context.setTransform(font.ratio, 0, 0, font.ratio, 0, 0)
      context.clearRect(0, 0, width, height)
    }
    const cellRect = (cells: { x: number; y: number; width: number; height: number }) =>
      [
        cells.x * font.width,
        cells.y * font.height,
        cells.width * font.width,
        cells.height * font.height,
      ] as const
    for (const placement of this.placements) {
      const image = this.images.get(placement.imageId)
      if (
        !image ||
        (image instanceof HTMLImageElement && !image.naturalWidth) ||
        !placement.pixelWidth ||
        !placement.pixelHeight
      )
        continue
      const context = this.layers[placement.layer].getContext('2d')!
      const scaleX = font.width / CORE_CELL.width
      const scaleY = font.height / CORE_CELL.height
      context.save()
      if (placement.clip) {
        context.beginPath()
        context.rect(...cellRect(placement.clip))
        context.clip()
      }
      for (const covered of placement.covered ?? []) {
        context.beginPath()
        context.rect(0, 0, width, height)
        context.rect(...cellRect(covered))
        context.clip('evenodd')
      }
      context.drawImage(
        image,
        placement.sourceX,
        placement.sourceY,
        placement.sourceWidth,
        placement.sourceHeight,
        unitsToCss(columnEdge(placement.x, font), font.units) + placement.xOffset * scaleX,
        placement.y * font.height + placement.yOffset * scaleY,
        placement.pixelWidth * scaleX,
        placement.pixelHeight * scaleY,
      )
      context.restore()
    }
  }

  /** An image still decoding is not waited for any more. */
  dispose() {
    this.images.clear()
  }
}
