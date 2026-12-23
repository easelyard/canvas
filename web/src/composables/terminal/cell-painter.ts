import { areaAt, programTakesMouse, type MouseArea } from '../../../../shared/terminal-mouse.ts'
import {
  UNDERLINE_MASK,
  type CellMirror,
  type CellRun,
  type CellStyle,
} from '../../../../shared/cell-wire.ts'
import { isDrawnGlyph } from '../../utils/terminal/cell-glyphs.ts'
import { detectLinks } from '../../utils/terminal/cell-links.ts'
import {
  cellFromPoint,
  columnEdge,
  unitsToCss,
  type CellMetrics,
} from '../../utils/terminal/cell-metrics.ts'
import {
  clusterAt,
  planRow,
  rowText,
  type RowPlan,
  type RowSegment,
} from '../../utils/terminal/cell-rows.ts'
import {
  cellPaint,
  BACKGROUND,
  cellPalette,
  cssColour,
  FACE_BOLD,
  FACE_ITALIC,
  type CellPaint,
  type CellTheme,
} from '../../utils/terminal/cell-style.ts'
import { selectedSpan, type CellRange } from '../../utils/terminal/cell-selection.ts'
import {
  layoutRatio,
  measureCellFont,
  type CellFont,
  type CellFontOptions,
} from '../../utils/terminal/cell-font.ts'
import {
  CORE_CELL,
  type TerminalGraphics,
  type ImageLayer,
} from '../../../../shared/terminal-graphics.ts'

/** The screen a painter shows: the mirror of a window, which the painter only reads. */
export type CellScreen = Pick<
  CellMirror,
  | 'revision'
  | 'cols'
  | 'rows'
  | 'foreground'
  | 'background'
  | 'cursor'
  | 'links'
  | 'styles'
  | 'lines'
>

export interface CellPainterOptions {
  font: CellFontOptions
  theme: CellTheme
  /** The grid's accessible name. */
  label?: string
  /** After the DOM shows a revision. */
  onPaint?(revision: number): void
  /** When the cell size changes: a new font, or a new pixel ratio. */
  onMetrics?(metrics: CellMetrics): void
  /** A primary click on a hyperlink or a web address. The painter opens nothing itself. */
  onLink?(uri: string, event: MouseEvent): void
}

interface LinkPiece {
  row: number
  column: number
  cells: number
  ink: string
}
interface LinkHit {
  uri: string
  /** Identifies the link among everything on screen. */
  key: string
  pieces(): LinkPiece[]
}

const NO_RUNS: readonly CellRun[] = []
const NO_STYLE: CellStyle = { attrs: 0, fg: -1, bg: -1, underline: -1, link: 0 }

/** Layout pixels, per whole pixel of ratio, that a row runs on under the next. */
const UNDER = 4

/**
 * A row's background: bands from top to bottom, each one gradient with hard stops and each
 * running on under the next. Every pixel is exactly one colour, or on a band's edge two.
 */
function rowBackground({ fills, tiles }: RowPlan, font: CellFont, base = BACKGROUND): string {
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

// Every painter with changes paints in one animation frame.
const waiting = new Set<CellPainter>()
let frameRequest = 0
function schedule(painter: CellPainter) {
  waiting.add(painter)
  frameRequest ||= requestAnimationFrame(() => {
    frameRequest = 0
    for (const each of [...waiting]) each.flush()
  })
}

// A new device pixel ratio (another screen, browser zoom) changes every painter's cell.
const painters = new Set<CellPainter>()
let stopWatchingRatio: (() => void) | undefined
function watchRatio() {
  const query = matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`)
  const changed = () => {
    for (const painter of painters) painter.refreshMetrics()
    watchRatio()
  }
  query.addEventListener('change', changed, { once: true })
  stopWatchingRatio = () => query.removeEventListener('change', changed)
}

/**
 * Paints a screen of cells as DOM rows. It runs no terminal emulation and keeps no copy of the
 * screen: told which rows changed, it reads them from the mirror, and reports cells and links back.
 *
 * A paint rebuilds only the rows that changed and reads nothing from layout. Sizes come from one
 * measurement per font, shared by every painter.
 */
export class CellPainter {
  readonly element: HTMLDivElement
  private readonly images: Record<ImageLayer, HTMLCanvasElement>
  private readonly paneBackgrounds = document.createElement('div')
  private paneRows: HTMLDivElement[] = []
  private readonly backgrounds = document.createElement('div')
  private backgroundRows: HTMLDivElement[] = []
  private layered = false
  private readonly selectionLayer: HTMLDivElement
  private readonly linkLayer: HTMLDivElement
  private readonly cursorElement: HTMLDivElement
  private preeditElement: HTMLDivElement | undefined
  private readonly options: CellPainterOptions
  private fontOptions: CellFontOptions
  private theme: CellTheme
  private font: CellFont | undefined
  /** The cell must be measured again before the next paint. */
  private stale = true
  private sized = false
  private focused = false
  private disposed = false

  private paints: (CellPaint | undefined)[] = []
  private palette: readonly number[]
  private rowElements: HTMLDivElement[] = []
  private dirty: boolean[] = []
  private placements: TerminalGraphics['placements'] = []
  private graphicsDirty = false
  private graphicsFont?: CellFont
  private graphicsCols = 0
  private graphicsRows = 0
  private graphicsImages = new Map<string, HTMLCanvasElement | HTMLImageElement>()

  private cursorAt = ''
  private cursorPhase = 'a'
  private preedit = ''
  private pointer: { column: number; row: number } | undefined
  /** The pointer is a touchpad's, which sends the program no hover: its links are the browser's. */
  private virtual = false
  /** Ctrl or ⌘ is held over the grid. */
  private modifier = false
  private mouseAreas: readonly MouseArea[] = []
  private hoverKey = ''
  private selection: CellRange | undefined

  private readonly screen

  constructor(host: HTMLElement, screen: CellScreen, options: CellPainterOptions) {
    this.screen = screen
    this.options = options
    this.fontOptions = options.font
    this.theme = options.theme
    this.palette = cellPalette(options.theme)
    const element = document.createElement('div')
    element.className = 'terminal-grid'
    // Readable in order by assistive technology, and never announced as it repaints.
    element.setAttribute('role', 'group')
    element.setAttribute('aria-live', 'off')
    if (options.label) element.setAttribute('aria-label', options.label)
    const canvas = (layer: ImageLayer) => {
      const element = document.createElement('canvas')
      element.className = 'tg-images'
      element.dataset.layer = layer
      element.width = element.height = 0
      element.setAttribute('aria-hidden', 'true')
      return element
    }
    this.images = {
      below_background: canvas('below_background'),
      below_text: canvas('below_text'),
      above_text: canvas('above_text'),
    }
    this.paneBackgrounds.className = 'tg-backgrounds'
    this.paneBackgrounds.setAttribute('aria-hidden', 'true')
    this.backgrounds.className = 'tg-backgrounds'
    this.backgrounds.setAttribute('aria-hidden', 'true')
    this.selectionLayer = document.createElement('div')
    this.selectionLayer.className = 'tg-selection'
    this.linkLayer = document.createElement('div')
    this.linkLayer.className = 'tg-links'
    this.cursorElement = document.createElement('div')
    this.cursorElement.className = 'tg-cursor'
    this.cursorElement.hidden = true
    for (const overlay of [this.selectionLayer, this.linkLayer, this.cursorElement])
      overlay.setAttribute('aria-hidden', 'true')
    element.append(
      this.paneBackgrounds,
      this.images.below_background,
      this.backgrounds,
      this.images.below_text,
      this.images.above_text,
      this.selectionLayer,
      this.linkLayer,
      this.cursorElement,
    )
    element.addEventListener('mousemove', this.pointerMoved)
    element.addEventListener('mouseleave', this.pointerLeft)
    element.addEventListener('click', this.clicked)
    this.element = element
    this.applyTheme()
    host.append(element)
    if (!painters.size) watchRatio()
    painters.add(this)
  }

  /** The cell in CSS pixels, measured once per font. */
  get metrics(): CellMetrics {
    const font = this.measure()
    return { width: font.width, height: font.height }
  }

  /** The window's default background, which also fills the margins around the grid. */
  get background(): string {
    return cssColour(this.screen.background ?? this.theme.background)
  }

  /** The mirror applied a message: a frame replaced everything, otherwise these rows changed. */
  update(change: { frame: boolean; rows: readonly number[] }) {
    const { screen } = this
    if (change.frame) {
      this.paints = []
      this.applyDefaults()
      while (this.rowElements.length > screen.rows) this.rowElements.pop()!.remove()
      while (this.rowElements.length < screen.rows) {
        const row = document.createElement('div')
        row.className = 'tg-row'
        this.images.above_text.before(row)
        this.rowElements.push(row)
      }
      this.dirty = new Array<boolean>(screen.rows).fill(true)
      this.sized = false
    } else for (const y of change.rows) this.dirty[y] = true
    schedule(this)
  }

  setGraphics(graphics?: TerminalGraphics) {
    const live = new Set(graphics?.placements.map((placement) => placement.imageId))
    for (const id of this.graphicsImages.keys()) if (!live.has(id)) this.graphicsImages.delete(id)
    for (const image of graphics?.images ?? []) {
      if (image.format === 'png') {
        const png = new Image()
        png.onload = () => {
          if (!this.disposed && this.graphicsImages.get(image.id) === png) {
            this.graphicsDirty = true
            schedule(this)
          }
        }
        png.src = 'data:image/png;base64,' + image.pixels
        this.graphicsImages.set(image.id, png)
        continue
      }
      const canvas = document.createElement('canvas')
      canvas.width = image.width
      canvas.height = image.height
      const pixels = Uint8Array.from(atob(image.pixels), (value) => value.charCodeAt(0))
      canvas
        .getContext('2d')!
        .putImageData(
          new ImageData(new Uint8ClampedArray(pixels.buffer), image.width, image.height),
          0,
          0,
        )
      this.graphicsImages.set(image.id, canvas)
    }
    this.placements =
      graphics?.placements.toSorted((a, b) => a.z - b.z || a.imageNumber - b.imageNumber) ?? []
    const layered = this.placements.some((p) => p.layer !== 'above_text')
    if (this.layered !== layered) {
      this.layered = layered
      this.element.dataset.imageUnderlay = String(layered)
      this.dirty.fill(true)
    }
    this.graphicsDirty = true
    schedule(this)
  }

  setFont(font: CellFontOptions) {
    this.fontOptions = font
    this.refreshMetrics()
  }

  /** Measures the cell again before the next paint: the pixel ratio or a CSS zoom changed. */
  refreshMetrics() {
    this.stale = true
    if (this.screen.revision >= 0) schedule(this)
    else if (this.font) this.measure()
  }

  setTheme(theme: CellTheme) {
    this.theme = theme
    this.palette = cellPalette(theme)
    this.paints = []
    this.applyTheme()
    this.dirty.fill(true)
    if (this.screen.revision >= 0) schedule(this)
  }

  /** Whether this grid has the keyboard: without it the cursor is an outline and does not blink. */
  setFocus(focused: boolean) {
    if (this.focused === focused) return
    this.focused = focused
    this.paintCursor()
  }

  /** Text an input method is composing, shown at the cursor; '' ends it. */
  setPreedit(text: string) {
    this.preedit = text
    this.paintCursor()
  }

  /** The cells shown as selected, from one cell through another in reading order. */
  setSelection(range?: CellRange) {
    this.selection = range
    this.paintSelection()
  }

  /** Where a pointer that sends no mouse events is: the link under it is underlined. */
  setPointer(cell?: { column: number; row: number }) {
    this.pointer = cell
    this.virtual = !!cell
    this.showHover()
  }

  /** Where the window's programs take the mouse (`MouseArea`). */
  setMouseAreas(areas: readonly MouseArea[]) {
    this.mouseAreas = areas
    this.showHover(true)
  }

  /**
   * Whether the browser handles a mouse event on a link itself: where the program takes the mouse,
   * only with Ctrl or ⌘ held; such an event is not the program's.
   */
  ownsLink(event: MouseEvent): boolean {
    const { column, row } = this.cellAt(event.clientX, event.clientY)
    return (
      !!this.link(column, row) &&
      (!programTakesMouse(this.mouseAreas, column, row) || event.ctrlKey || event.metaKey)
    )
  }
  /**
   * A press or move with Ctrl or ⌘ on a link where the program takes the mouse: the browser's
   * link, so the program is not told of it.
   */
  withholds(event: MouseEvent): boolean {
    if (!event.ctrlKey && !event.metaKey) return false
    const { column, row } = this.cellAt(event.clientX, event.clientY)
    return programTakesMouse(this.mouseAreas, column, row) && !!this.link(column, row)
  }
  /** A program that takes the mouse keeps its links from a plain pointer. */
  private linkForPointer(column: number, row: number) {
    return this.virtual || this.modifier || !programTakesMouse(this.mouseAreas, column, row)
      ? this.link(column, row)
      : undefined
  }

  /** The hyperlink or web address at a cell. */
  linkAt(column: number, row: number): string | undefined {
    return this.link(column, row)?.uri
  }

  /** The cell under a viewport point, clamped to the grid; exact whatever scales the page. */
  cellAt(clientX: number, clientY: number): { column: number; row: number } {
    return cellFromPoint(this.element.getBoundingClientRect(), this.screen, clientX, clientY)
  }

  /** The cursor's cell in the grid's own unscaled CSS pixels, to place an input method. */
  cursorBox(): { left: number; top: number; width: number; height: number } | undefined {
    const { font } = this
    const { cursor } = this.screen
    if (!font) return
    const cell = clusterAt(this.screen.lines[cursor.y] ?? NO_RUNS, cursor.x)
    const column = cell?.column ?? cursor.x
    return {
      left: columnEdge(column, font) / font.units,
      top: cursor.y * font.height,
      width: (cell?.cells ?? 1) * font.width,
      height: font.height,
    }
  }

  /** Paints now what would otherwise wait for the next animation frame. */
  flush() {
    waiting.delete(this)
    const { screen } = this
    if (this.disposed || screen.revision < 0) return
    const font = this.measure()
    if (!this.sized) {
      const style = this.element.style
      style.width = `${unitsToCss(columnEdge(screen.cols, font), font.units)}px`
      style.height = `${screen.rows * font.height}px`
      this.sized = true
      this.paintSelection()
    }
    const count = this.layered ? screen.rows : 0
    for (const [rows, parent] of [
      [this.backgroundRows, this.backgrounds],
      [this.paneRows, this.paneBackgrounds],
    ] as const) {
      while (rows.length > count) rows.pop()!.remove()
      while (rows.length < count) {
        const row = document.createElement('div')
        parent.append(row)
        rows.push(row)
      }
    }
    for (let y = 0; y < screen.rows; y++) {
      if (!this.dirty[y]) continue
      this.dirty[y] = false
      this.paintRow(y, font)
    }
    if (
      this.graphicsDirty ||
      this.graphicsFont !== font ||
      this.graphicsCols !== screen.cols ||
      this.graphicsRows !== screen.rows
    ) {
      this.paintGraphics(font)
      this.graphicsDirty = false
      this.graphicsFont = font
      this.graphicsCols = screen.cols
      this.graphicsRows = screen.rows
    }
    this.paintCursor()
    this.showHover(true)
    this.options.onPaint?.(screen.revision)
  }

  private paintGraphics(font: CellFont) {
    const { screen } = this
    const cssWidth = unitsToCss(columnEdge(screen.cols, font), font.units),
      cssHeight = screen.rows * font.height,
      pixelWidth = Math.ceil(cssWidth * font.ratio),
      pixelHeight = Math.ceil(cssHeight * font.ratio)
    for (const layer of Object.keys(this.images) as ImageLayer[]) {
      const canvas = this.images[layer]
      if (!this.placements.some((p) => p.layer === layer)) {
        if (canvas.width) canvas.width = canvas.height = 0
        continue
      }
      if (canvas.width !== pixelWidth) canvas.width = pixelWidth
      if (canvas.height !== pixelHeight) canvas.height = pixelHeight
      canvas.style.width = cssWidth + 'px'
      canvas.style.height = cssHeight + 'px'
      const context = canvas.getContext('2d')!
      context.setTransform(font.ratio, 0, 0, font.ratio, 0, 0)
      context.clearRect(0, 0, cssWidth, cssHeight)
    }
    for (const placement of this.placements) {
      const context = this.images[placement.layer].getContext('2d')!
      const image = this.graphicsImages.get(placement.imageId)
      if (
        !image ||
        (image instanceof HTMLImageElement && !image.naturalWidth) ||
        !placement.pixelWidth ||
        !placement.pixelHeight
      )
        continue
      const left = unitsToCss(columnEdge(placement.x, font), font.units),
        top = placement.y * font.height,
        scaleX = font.width / CORE_CELL.width,
        scaleY = font.height / CORE_CELL.height
      context.save()
      if (placement.clip) {
        const { x, y, width, height } = placement.clip
        context.beginPath()
        context.rect(x * font.width, y * font.height, width * font.width, height * font.height)
        context.clip()
      }
      for (const rect of placement.covered ?? []) {
        context.beginPath()
        context.rect(0, 0, cssWidth, cssHeight)
        context.rect(
          rect.x * font.width,
          rect.y * font.height,
          rect.width * font.width,
          rect.height * font.height,
        )
        context.clip('evenodd')
      }
      context.drawImage(
        image,
        placement.sourceX,
        placement.sourceY,
        placement.sourceWidth,
        placement.sourceHeight,
        left + placement.xOffset * scaleX,
        top + placement.yOffset * scaleY,
        placement.pixelWidth * scaleX,
        placement.pixelHeight * scaleY,
      )
      context.restore()
    }
  }

  dispose() {
    this.disposed = true
    waiting.delete(this)
    painters.delete(this)
    if (!painters.size) stopWatchingRatio?.()
    this.element.removeEventListener('mousemove', this.pointerMoved)
    this.element.removeEventListener('mouseleave', this.pointerLeft)
    this.element.removeEventListener('click', this.clicked)
    window.removeEventListener('keydown', this.modifierChanged)
    window.removeEventListener('keyup', this.modifierChanged)
    this.element.remove()
  }

  private applyDefaults() {
    const style = this.element.style
    style.setProperty('--tg-fg', cssColour(this.screen.foreground ?? this.theme.foreground))
    style.setProperty('--tg-bg', this.background)
  }

  private applyTheme() {
    const style = this.element.style
    const { theme } = this
    this.applyDefaults()
    style.setProperty('--tg-cursor', cssColour(theme.cursor))
    style.setProperty('--tg-cursor-accent', cssColour(theme.cursorAccent))
    style.setProperty('--tg-select', cssColour(theme.selectionBackground))
    if (theme.selectionForeground === undefined) style.removeProperty('--tg-select-fg')
    else style.setProperty('--tg-select-fg', cssColour(theme.selectionForeground))
  }

  private measure(): CellFont {
    if (this.font && !this.stale) return this.font
    // Detached, the ratio is a guess: measure again once the grid is in the page.
    const connected = this.element.isConnected
    const ratio = connected ? layoutRatio(this.element) : window.devicePixelRatio || 1
    const font = measureCellFont(this.fontOptions, ratio)
    this.stale = !connected
    if (font === this.font) return font
    this.font = font
    const style = this.element.style
    const { options } = font
    style.fontFamily = options.family
    style.fontSize = `${options.size}px`
    style.fontVariantLigatures = options.ligatures ? 'normal' : 'none'
    style.fontFeatureSettings = options.ligatures
      ? '"calt" 1, "liga" 1'
      : '"calt" 0, "liga" 0, "dlig" 0'
    style.letterSpacing = `${font.spacing}px`
    style.setProperty('--tg-h', `${unitsToCss(Math.round(font.height * font.units), font.units)}px`)
    style.setProperty(
      '--tg-under',
      `${unitsToCss(UNDER * Math.ceil(font.ratio) * 64, font.units)}px`,
    )
    style.setProperty('--tg-line', `${font.light / font.ratio}px`)
    this.sized = false
    this.dirty.fill(true)
    this.options.onMetrics?.({ width: font.width, height: font.height })
    return font
  }

  private readonly paintOf = (index: number): CellPaint =>
    (this.paints[index] ??= cellPaint(
      this.screen.styles[index] ?? NO_STYLE,
      this.palette,
      this.theme,
    ))

  private paintRow(y: number, font: CellFont) {
    const plan = planRow(
      this.screen.lines[y] ?? NO_RUNS,
      this.paintOf,
      font,
      font.glyphs,
      this.layered,
    )
    const row = this.rowElements[y]!
    const background = rowBackground(plan, font, this.layered ? 'transparent' : BACKGROUND)
    if (plan.baseFills) {
      const base = rowBackground(
        { fills: plan.baseFills, tiles: [], segments: [] },
        font,
        'transparent',
      )
      const paneRow = this.paneRows[y]!
      if (paneRow.style.background !== base) paneRow.style.background = base
    }
    const paper = this.backgroundRows[y] ?? row
    if (paper !== row) row.style.background = ''
    if (paper.style.background !== background) paper.style.background = background
    row.replaceChildren(...plan.segments.map((segment) => this.segmentElement(segment, font)))
  }

  private segmentElement(segment: RowSegment, font: CellFont): HTMLElement {
    const element = document.createElement('span')
    const width =
      columnEdge(segment.column + segment.cells, font) - columnEdge(segment.column, font)
    element.className =
      'tg-seg' + (segment.hidden ? ' tg-hidden' : '') + (segment.blink ? ' tg-blink' : '')
    const start = columnEdge(segment.column, font)
    const drawn = segment.drawn.length
      ? font.glyphs.paint(
          segment.drawn.map(({ code, column, cells }) => ({
            code,
            x: (columnEdge(column, font) - start) / 64,
            end: (columnEdge(column + cells, font) - start) / 64,
          })),
          segment.ink,
          segment.paper,
        )
      : ''
    element.style.cssText =
      `width:${unitsToCss(width, font.units)}px;` + (drawn ? `background:${drawn};` : '')
    for (const node of segment.nodes) {
      if (!node.className && !node.css && !node.box) {
        element.append(node.text)
        continue
      }
      const span = document.createElement('span')
      span.textContent = node.text
      if (node.box) {
        span.className = node.className ? `tg-box ${node.className}` : 'tg-box'
        span.style.cssText = `${node.css}width:${node.box * font.width}px;`
      } else {
        if (node.className) span.className = node.className
        if (node.css) span.style.cssText = node.css
      }
      element.append(span)
    }
    return element
  }

  private paintCursor() {
    const { font, cursorElement: element } = this
    const { cursor, lines } = this.screen
    const box = cursor.visible && this.cursorBox()
    element.hidden = !box
    if (this.preeditElement) this.preeditElement.hidden = !box || !this.preedit
    if (!box || !font) return
    const place = `translate(${box.left}px,${box.top}px)`
    const shape = this.focused ? cursor.shape : 'outline'
    const cell = shape === 'block' ? clusterAt(lines[cursor.y] ?? NO_RUNS, cursor.x) : undefined
    const code = cell?.cluster.codePointAt(0) ?? 0
    const drawn =
      !!cell && cell.cells === 1 && cell.cluster.length === 1 && isDrawnGlyph(code)
        ? font.glyphs.paint(
            [{ code, x: 0, end: font.width * font.ratio }],
            'var(--tg-cursor-accent)',
            'var(--tg-cursor)',
          )
        : ''
    const face = cell ? this.paintOf(cell.style).face : 0
    element.className =
      'tg-cursor' + (face & FACE_BOLD ? ' tg-b' : '') + (face & FACE_ITALIC ? ' tg-i' : '')
    element.dataset.shape = shape
    element.style.cssText =
      `width:${box.width}px;transform:${place};` + (drawn ? `background-image:${drawn};` : '')
    const text = cell && !drawn ? cell.cluster : ''
    if (element.textContent !== text) element.textContent = text
    // A cursor that moved shows at once: the blink starts over.
    const at = `${cursor.x},${cursor.y}`
    if (at !== this.cursorAt) {
      this.cursorAt = at
      this.cursorPhase = this.cursorPhase === 'a' ? 'b' : 'a'
    }
    if (this.focused && cursor.blink) element.dataset.blink = this.cursorPhase
    else delete element.dataset.blink

    if (!this.preedit && !this.preeditElement) return
    if (!this.preeditElement) {
      this.preeditElement = document.createElement('div')
      this.preeditElement.className = 'tg-preedit'
      this.preeditElement.setAttribute('aria-hidden', 'true')
      element.after(this.preeditElement)
    }
    this.preeditElement.hidden = !this.preedit
    this.preeditElement.textContent = this.preedit
    this.preeditElement.style.transform = place
  }

  /** Marks the selected cells, row by row, over the text. */
  private paintSelection() {
    const { font, selection, screen } = this
    const boxes: HTMLElement[] = []
    if (font && selection)
      for (let row = selection.start.row; row <= selection.end.row && row < screen.rows; row++) {
        const [from, to] = selectedSpan(selection, row, screen.cols)
        const left = columnEdge(from, font)
        const element = document.createElement('div')
        element.style.cssText = `left:${left / font.units}px;top:${row * font.height}px;width:${(columnEdge(to, font) - left) / font.units}px;`
        boxes.push(element)
      }
    this.selectionLayer.replaceChildren(...boxes)
  }

  private link(column: number, row: number): LinkHit | undefined {
    const { lines, links, cols } = this.screen
    const runs = lines[row]
    const cell = runs && clusterAt(runs, column)
    if (!runs || !cell) return
    const link = this.paintOf(cell.style).link
    const span = (y: number, from: number, to: number) => {
      const pieces: LinkPiece[] = []
      for (const run of lines[y]!) {
        const paint = this.paintOf(run.style)
        const left = Math.max(run.column, from)
        const right = Math.min(run.column + run.columns, to)
        // A cell the program already underlines keeps its own line: the hover adds none.
        if (
          left < right &&
          (!link || paint.link === link) &&
          !((this.screen.styles[run.style] ?? NO_STYLE).attrs & UNDERLINE_MASK)
        ) {
          const last = pieces.at(-1)
          if (last && last.column + last.cells === left && last.ink === paint.ink)
            last.cells += right - left
          else pieces.push({ row: y, column: left, cells: right - left, ink: paint.ink })
        }
      }
      return pieces
    }
    if (link) {
      const uri = links[link - 1]
      if (!uri) return
      // A hyperlink may wrap and change style: every cell that carries it is the link.
      const pieces = () => lines.flatMap((_, y) => span(y, 0, cols))
      return { uri, key: `link ${link}`, pieces }
    }
    const { text, columns } = rowText(runs)
    for (const found of detectLinks(text)) {
      const from = columns[found.start]!
      const to = columns[found.end]!
      if (column >= from && column < to)
        return {
          uri: found.uri,
          key: `text ${row} ${from} ${to} ${found.uri}`,
          pieces: () => span(row, from, to),
        }
    }
  }

  /** Underlines the link under the pointer, on every row it covers. */
  private showHover(repainted = false) {
    const { pointer, font } = this
    const link = pointer && this.linkForPointer(pointer.column, pointer.row)
    // The pointer a program asked for (OSC 22), unless a link under it shows its own.
    const shape =
      pointer && !link && !this.virtual
        ? (areaAt(this.mouseAreas, pointer.column, pointer.row)?.pointer ?? '')
        : ''
    if (this.element.style.cursor !== shape) this.element.style.cursor = shape
    const key = link?.key ?? ''
    // The same link is redrawn only when the rows under it may have changed.
    if (key === this.hoverKey && !(repainted && key)) return
    this.hoverKey = key
    this.element.classList.toggle('tg-link', !!link)
    this.linkLayer.replaceChildren(
      ...(link && font ? link.pieces() : []).map((piece) => {
        const element = document.createElement('div')
        const left = columnEdge(piece.column, font!)
        const width = columnEdge(piece.column + piece.cells, font!) - left
        element.style.cssText = `left:${left / font!.units}px;top:${piece.row * font!.height}px;width:${width / font!.units}px;color:${piece.ink};`
        return element
      }),
    )
  }

  private readonly pointerMoved = (event: MouseEvent) => {
    const cell = this.cellAt(event.clientX, event.clientY),
      modifier = event.ctrlKey || event.metaKey
    // Only while the pointer is over the grid; adding the same listener again does nothing.
    window.addEventListener('keydown', this.modifierChanged)
    window.addEventListener('keyup', this.modifierChanged)
    const same = cell.column === this.pointer?.column && cell.row === this.pointer.row
    if (same && !this.virtual && modifier === this.modifier) return
    this.pointer = cell
    this.virtual = false
    this.modifier = modifier
    this.showHover()
  }

  /** Ctrl or ⌘ pressed or let go over a still pointer. */
  private readonly modifierChanged = (event: KeyboardEvent) => {
    const modifier = event.ctrlKey || event.metaKey
    if (modifier === this.modifier) return
    this.modifier = modifier
    this.showHover()
  }

  private readonly pointerLeft = () => {
    window.removeEventListener('keydown', this.modifierChanged)
    window.removeEventListener('keyup', this.modifierChanged)
    this.pointer = undefined
    this.modifier = false
    this.showHover()
  }

  private readonly clicked = (event: MouseEvent) => {
    if (!this.options.onLink || event.button !== 0 || !this.ownsLink(event)) return
    const cell = this.cellAt(event.clientX, event.clientY)
    const uri = this.linkAt(cell.column, cell.row)
    if (uri) this.options.onLink(uri, event)
  }
}
