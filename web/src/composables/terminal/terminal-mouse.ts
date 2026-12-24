import type { CellPoint } from '../../utils/terminal/cell-selection.ts'
import { encodeMouse, type EncodedMouse } from '../../utils/terminal/terminal-encoder.ts'
import type { TerminalSelection } from './terminal-selection.ts'

interface MouseOptions {
  /** This view may send input now. */
  active(): boolean
  /** The cell under a viewport point, clamped to the grid. */
  cell(x: number, y: number): CellPoint
  send(data: string): void
  /** Passive motion is reported too. */
  hover(): boolean
  selection: TerminalSelection
  /** A press that selects in this browser instead of reaching the program. */
  selects(event: MouseEvent): boolean
  /** A press or move that the browser keeps for itself, such as Ctrl or ⌘ on a link. */
  withholds(event: MouseEvent): boolean
  /** A row's height on screen, in CSS pixels. */
  rowHeight(): number
}

type Modifiers = Pick<MouseEvent, 'shiftKey' | 'altKey' | 'ctrlKey'>

/**
 * The mouse of a terminal: left and middle presses, drags, motion and the wheel become reports
 * for the cell under the pointer. Motion inside one cell is reported once. The right button has
 * its own owner (`bindTerminalMouseDefaults`).
 */
export function bindTerminalMouse(surface: HTMLElement, options: MouseOptions) {
  let held: 'left' | 'middle' | 'select' | undefined
  let last: CellPoint | undefined
  let wheel = 0
  /** Listens to the page while a button is held. */
  let gesture: AbortController | undefined

  function report(
    type: EncodedMouse['type'],
    button: EncodedMouse['button'],
    cell: CellPoint,
    modifiers: Modifiers,
  ) {
    options.send(
      encodeMouse({
        type,
        button,
        ...cell,
        shift: modifiers.shiftKey,
        alt: modifiers.altKey,
        ctrl: modifiers.ctrlKey,
      }),
    )
  }
  /** A move, unless the pointer is still in the cell last reported. */
  function moved(button: EncodedMouse['button'], cell: CellPoint, modifiers: Modifiers) {
    if (last?.column === cell.column && last.row === cell.row) return
    last = cell
    report('move', button, cell, modifiers)
  }
  const at = (event: MouseEvent) => options.cell(event.clientX, event.clientY)

  const drag = (event: MouseEvent) => {
    if (held === 'select') options.selection.extend(at(event))
    else if (held && options.active()) moved(held, at(event), event)
  }
  const release = (event: MouseEvent) => {
    if (!held || event.button !== (held === 'middle' ? 1 : 0)) return
    if (held !== 'select' && options.active()) report('release', held, at(event), event)
    drop()
  }
  function drop() {
    held = undefined
    gesture?.abort()
  }
  const press = (event: MouseEvent) => {
    // The hidden input keeps the keyboard: a press on the grid must not take focus from it.
    event.preventDefault()
    if (event.button > 1 || held || options.withholds(event)) return
    const cell = at(event)
    if (event.button === 0 && options.selects(event)) {
      held = 'select'
      options.selection.begin(cell, event.detail)
    } else {
      if (!options.active()) return
      held = event.button === 0 ? 'left' : 'middle'
      last = cell
      report('press', held, cell, event)
    }
    gesture = new AbortController()
    const anywhere = { capture: true, signal: gesture.signal }
    const document = surface.ownerDocument
    document.addEventListener('mousemove', drag, anywhere)
    document.addEventListener('mouseup', release, anywhere)
    document.defaultView?.addEventListener('blur', cancel, { signal: gesture.signal })
  }
  const hover = (event: MouseEvent) => {
    // A pointer on its way to select, or beside a selection, is not the program's.
    if (held || event.buttons || !options.hover() || options.selection.active) return
    if (options.active() && !options.selects(event) && !options.withholds(event))
      moved('none', at(event), event)
  }
  const left = () => {
    if (!held) last = undefined
  }
  const turned = (event: WheelEvent) => {
    // The canvas keeps a wheel that is not the terminal's from getting here.
    if (!options.active()) return
    event.preventDefault()
    event.stopPropagation()
    // As xterm.js counts it: whole rows per event, the rest carried to the next.
    const rows =
      event.deltaMode === WheelEvent.DOM_DELTA_PIXEL
        ? event.deltaY / Math.max(1, options.rowHeight())
        : event.deltaY
    wheel += rows
    const whole = Math.trunc(wheel)
    wheel -= whole
    if (whole) report('wheel', whole > 0 ? 'down' : 'up', at(event), event)
  }
  const cancel = () => {
    if (held && held !== 'select' && last && options.active())
      report('release', held, last, { shiftKey: false, altKey: false, ctrlKey: false })
    drop()
  }
  const listening = new AbortController()
  const { signal } = listening
  surface.addEventListener('mousedown', press, { signal })
  surface.addEventListener('mousemove', hover, { signal })
  surface.addEventListener('mouseleave', left, { signal })
  surface.addEventListener('wheel', turned, { passive: false, signal })
  return {
    cancel,
    dispose() {
      cancel()
      listening.abort()
    },
  }
}
