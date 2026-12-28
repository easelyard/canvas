import { effectScope } from 'vue'
import { useEventListener, useResizeObserver } from '@vueuse/core'
import { encodeMouse, type EncodedMouse } from '../../utils/terminal/terminal-encoder.ts'
import type { TerminalModifiers } from '../../utils/terminal/terminal-input.ts'
import {
  TouchpadGesture,
  type TouchpadButton,
  type TouchpadControl,
} from '../../utils/terminal/touchpad-gesture.ts'

interface TouchpadOptions {
  active(): boolean
  enabled(): boolean
  hover(): boolean
  focus(): void
  modifiers(): TerminalModifiers
  copyGesture(): void
  grid(): { cols: number; rows: number }
  send(data: string): void
  /** Passive motion is kept from the program while this browser has a selection. */
  selecting(): boolean
  /** Where the pointer is, for the link under it; nothing when it is gone. */
  point(cell?: { column: number; row: number }): void
  /** A left click landed on a cell. */
  click(cell: { column: number; row: number }): void
}

function rightClick(
  screen: HTMLElement,
  { clientX, clientY }: { clientX: number; clientY: number },
  modifiers: TerminalModifiers,
) {
  // Let the existing right-button preference and pane menu own this gesture.
  screen.dispatchEvent(
    new PointerEvent('pointerdown', {
      bubbles: true,
      cancelable: true,
      pointerType: 'touch',
      button: 2,
      buttons: 2,
      clientX,
      clientY,
    }),
  )
  for (const type of ['mousedown', 'mouseup', 'contextmenu'])
    screen.dispatchEvent(
      new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        button: 2,
        buttons: type === 'mousedown' ? 2 : 0,
        clientX,
        clientY,
        shiftKey: modifiers.shift,
        ctrlKey: modifiers.ctrl,
        altKey: modifiers.alt,
        metaKey: modifiers.meta,
      }),
    )
}

/** One browser-local pointer; native pane ownership still goes through terminal input. */
class Touchpad {
  private readonly cursor: HTMLElement
  private readonly surface: HTMLElement
  private readonly screen: HTMLElement
  private readonly options: TouchpadOptions
  private readonly position = { x: 0.5, y: 0.5 }
  private left = false
  private dragged = false
  private pointing = false
  private remainderX = 0
  private remainderY = 0
  private readonly gesture: TouchpadGesture
  private readonly scope = effectScope(true)

  constructor(surface: HTMLElement, screen: HTMLElement, options: TouchpadOptions) {
    this.surface = surface
    this.screen = screen
    this.options = options
    const cursor = document.createElement('div')
    cursor.className = 'terminal-touchpad-cursor'
    cursor.hidden = true
    cursor.setAttribute('aria-hidden', 'true')
    cursor.innerHTML =
      '<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><path d="M3 2l17 12-8 1-4 7z" fill="#fff" stroke="#111317" stroke-width="2" stroke-linejoin="round"/></svg>'
    screen.appendChild(cursor)
    Object.assign(cursor.style, {
      position: 'absolute',
      pointerEvents: 'none',
      zIndex: '8',
      transformOrigin: 'top left',
    })
    this.cursor = cursor
    this.gesture = new TouchpadGesture({
      move: (x, y) => this.move(x, y),
      scroll: (x, y) => this.scroll(x, y),
      tap: (button) => this.click(button),
      startDrag: () => this.pressLeft(),
      endDrag: (cancelled) => this.finishDrag(cancelled),
    })
    // Terminal sessions outlive their card component when maximization moves hosts.
    this.scope.run(() => {
      useEventListener(
        surface,
        ['touchstart', 'touchmove'],
        (event: TouchEvent) => this.touch(event),
        {
          passive: false,
        },
      )
      useEventListener(surface, 'touchend', (event: TouchEvent) => this.end(event), {
        passive: false,
      })
      useEventListener(surface, 'touchcancel', () => this.cancel())
      useEventListener(surface, 'focusout', () =>
        queueMicrotask(() => {
          if (!this.surface.contains(this.surface.ownerDocument.activeElement)) this.cancel()
        }),
      )
      useResizeObserver(screen, () => this.render())
    })
  }

  private active() {
    return this.options.enabled() && this.options.active() && this.screen.isConnected
  }
  private point() {
    const rect = this.screen.getBoundingClientRect()
    return {
      rect,
      clientX: rect.left + this.position.x * rect.width,
      clientY: rect.top + this.position.y * rect.height,
    }
  }
  private render() {
    this.cursor.hidden = !this.active()
    if (this.cursor.hidden) return
    const { rect } = this.point()
    const scale = rect.width / this.screen.offsetWidth || 1
    this.cursor.style.left = `${this.position.x * this.screen.offsetWidth}px`
    this.cursor.style.top = `${this.position.y * this.screen.offsetHeight}px`
    this.cursor.style.transform = `translate(-2px,-2px) scale(${1 / scale})`
  }
  private cell() {
    const { cols, rows } = this.options.grid()
    return {
      column: Math.min(cols - 1, Math.floor(this.position.x * cols)),
      row: Math.min(rows - 1, Math.floor(this.position.y * rows)),
    }
  }
  private report(type: EncodedMouse['type'], button: EncodedMouse['button']) {
    if (this.active())
      this.options.send(encodeMouse({ type, button, ...this.cell(), ...this.options.modifiers() }))
  }
  private showPointer(shown: boolean) {
    this.pointing = shown
    this.options.point(shown ? this.cell() : undefined)
  }
  private release() {
    if (this.left) this.report('release', 'left')
    this.left = false
    this.dragged = false
  }
  private pressLeft() {
    if (!this.active() || this.left) return false
    this.left = true
    this.report('press', 'left')
    return true
  }
  private finishDrag(cancelled: boolean) {
    const copied = this.dragged && !cancelled
    this.release()
    if (copied) this.options.copyGesture()
  }
  private click(button: TouchpadButton) {
    if (!this.active() || this.left) return
    this.options.focus()
    if (button === 'right') rightClick(this.screen, this.point(), this.options.modifiers())
    else {
      this.report('press', button)
      this.report('release', button)
      if (button === 'left') {
        this.showPointer(true)
        this.options.click(this.cell())
      }
    }
  }
  private move(x: number, y: number) {
    if (!this.active()) return
    const { rect } = this.point()
    if (!rect.width || !rect.height) return
    this.position.x = Math.max(0, Math.min(1 - 1 / rect.width, this.position.x + x / rect.width))
    this.position.y = Math.max(0, Math.min(1 - 1 / rect.height, this.position.y + y / rect.height))
    this.render()
    this.dragged ||= this.left
    if (!this.left) this.showPointer(true)
    if (this.left) this.report('move', 'left')
    else if (this.options.hover() && !this.options.selecting()) this.report('move', 'none')
  }
  private scroll(x: number, y: number) {
    if (!this.active() || this.left) return
    const { rect } = this.point(),
      step = Math.max(8, rect.height / this.options.grid().rows)
    this.remainderX += x
    this.remainderY += y
    for (const [delta, forward, back] of [
      [this.remainderX, 'scrollRight', 'scrollLeft'],
      [this.remainderY, 'down', 'up'],
    ] as const) {
      const count = Math.trunc(delta / step)
      for (let i = 0; i < Math.min(15, Math.abs(count)); i++)
        this.report('wheel', count > 0 ? forward : back)
    }
    this.remainderX %= step
    this.remainderY %= step
  }
  private touch(event: TouchEvent) {
    if (!this.active()) {
      this.gesture.cancel()
      return
    }
    event.preventDefault()
    event.stopPropagation()
    // A finger holding a virtual button is outside the terminal touch surface.
    this.gesture.update(this.fingers(event), performance.now())
  }
  private end(event: TouchEvent) {
    if (!this.active()) {
      this.gesture.cancel()
      return
    }
    event.preventDefault()
    event.stopPropagation()
    this.gesture.end(this.fingers(event).length, performance.now())
  }
  private fingers(event: TouchEvent) {
    return [...event.touches].filter(
      (touch) => touch.target instanceof Node && this.surface.contains(touch.target),
    )
  }
  /** Cancel any gesture, releasing its button and clearing the pointer. */
  cancel() {
    this.gesture.cancel()
    this.release()
    this.remainderX = this.remainderY = 0
    if (this.pointing) this.showPointer(false)
  }
  refresh() {
    if (!this.active()) this.cancel()
    this.render()
  }
  control(action: TouchpadControl) {
    this.gesture.cancel()
    if (action.type === 'left' && !action.pressed) {
      this.finishDrag(!!action.cancelled)
      return
    }
    if (!this.active()) return
    if (!this.surface.contains(this.surface.ownerDocument.activeElement)) this.options.focus()
    if (action.type === 'left') this.pressLeft()
    else if (action.type === 'click') this.click(action.button)
    else this.scroll(action.x, action.y)
  }
  dispose() {
    this.cancel()
    this.scope.stop()
    this.cursor.remove()
  }
}

export function bindTerminalTouchpad(
  surface: HTMLElement,
  screen: HTMLElement,
  options: TouchpadOptions,
) {
  return new Touchpad(surface, screen, options)
}
