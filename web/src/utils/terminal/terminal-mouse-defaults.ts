import type { RightClickMode } from '../../composables/terminal/terminal-settings.ts'

export type RightMouseAction = 'down' | 'drag' | 'up'

/** One right-click gesture has one owner, even if a peer changes its preference. */
export function bindTerminalMouseDefaults(
  surface: HTMLElement,
  active: () => boolean,
  mode: () => RightClickMode,
  send: (event: MouseEvent, action: RightMouseAction) => boolean,
) {
  let middlePaste = false
  /** Listens to the page while the right button is down. */
  let gesture: AbortController | undefined
  let right: { mode: RightClickMode; held: boolean; last?: MouseEvent } | undefined
  const prevent = (event: Event) => {
    event.preventDefault()
    event.stopImmediatePropagation()
  }
  const reset = () => {
    if (right?.held && right.mode === 'terminal' && right.last) send(right.last, 'up')
    gesture?.abort()
    middlePaste = false
    right = undefined
  }
  const nextPointer = (event: PointerEvent) => {
    middlePaste = false
    if (right?.held && !(event.buttons & 2)) reset()
    else if (!right?.held) right = undefined
  }
  const key = () => {
    middlePaste = false
    if (!right?.held) right = undefined
  }
  const pointer = (event: PointerEvent) => {
    middlePaste = active() && event.button === 1
    if (active() && event.button === 2) right = { mode: mode(), held: false }
  }
  const press = (event: MouseEvent) => {
    if (event.button !== 2 || !active()) return
    right ||= { mode: mode(), held: false }
    right.last = event
    prevent(event)
    right.held = right.mode === 'menu' || send(event, 'down')
    if (!right.held) return
    gesture?.abort()
    gesture = new AbortController()
    const anywhere = { capture: true, signal: gesture.signal }
    document.addEventListener('mousemove', move, anywhere)
    document.addEventListener('mouseup', release, anywhere)
  }
  const move = (event: MouseEvent) => {
    if (!right?.held || !(event.buttons & 2)) return
    right.last = event
    prevent(event)
    if (active() && right.mode === 'terminal') send(event, 'drag')
  }
  const release = (event: MouseEvent) => {
    if (!right?.held || event.button !== 2) return
    prevent(event)
    if (active() && right.mode === 'terminal') send(event, 'up')
    // Windows dispatches contextmenu after mouseup; retain this gesture's mode.
    right.held = false
    gesture?.abort()
  }
  const context = (event: Event) => {
    if (active()) prevent(event)
  }
  const paste = (event: Event) => {
    const native = middlePaste
    middlePaste = false
    // Chromium can emit primary-selection paste even after cancelled auxclick.
    if (native) context(event)
  }
  const auxiliary = (event: MouseEvent) => {
    if (event.button === 1) context(event)
  }
  const document = surface.ownerDocument
  const listening = new AbortController()
  const { signal } = listening
  const options = { capture: true, signal }
  document.addEventListener('pointerdown', nextPointer, options)
  document.addEventListener('keydown', key, options)
  document.addEventListener('visibilitychange', reset, { signal })
  document.defaultView?.addEventListener('blur', reset, { signal })
  surface.addEventListener('pointerdown', pointer, options)
  surface.addEventListener('mousedown', press, options)
  surface.addEventListener('paste', paste, options)
  surface.addEventListener('contextmenu', context, options)
  surface.addEventListener('auxclick', auxiliary, options)
  return {
    allowsContextMenu: () => (right?.mode || mode()) === 'menu',
    dispose() {
      reset()
      listening.abort()
    },
  }
}
