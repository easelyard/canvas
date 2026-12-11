/** Pixel geometry used by Core and the VT projection of each pane. */
export const CORE_CELL = { width: 8, height: 16 } as const

export interface TerminalGraphicImage {
  /** Identifies immutable pixels within the terminal channel. */
  id: string
  width: number
  height: number
  format?: 'png'
  pixels: string
}

export interface CellRect {
  x: number
  y: number
  width: number
  height: number
}

export type ImageLayer = 'below_background' | 'below_text' | 'above_text'

export interface TerminalGraphicPlacement {
  imageId: string
  /** Kitty orders equal-z placements by the program's numeric image ID. */
  imageNumber: number
  x: number
  y: number
  z: number
  layer: ImageLayer
  pixelWidth: number
  pixelHeight: number
  xOffset: number
  yOffset: number
  sourceX: number
  sourceY: number
  sourceWidth: number
  sourceHeight: number
  clip?: CellRect
  covered?: CellRect[]
}

export interface TerminalGraphics {
  images: TerminalGraphicImage[]
  placements: TerminalGraphicPlacement[]
}
