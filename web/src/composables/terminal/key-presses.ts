import { computed, onScopeDispose, ref, shallowReactive } from 'vue'
import { useEventListener } from '@vueuse/core'
import { modifierKeys, repeats, type Keycap } from '../../utils/terminal/key-deck.ts'
import { shifted } from '../../utils/terminal/terminal-encoder.ts'
import type { TerminalModifiers } from '../../utils/terminal/terminal-input.ts'

interface HeldModifier {
  target: HTMLElement
  modifier: keyof TerminalModifiers
  previous: boolean
  /** A key was pressed with it: it was a chord, not a latch. */
  used: boolean
}
interface HeldKey {
  target: HTMLElement
  pointer: number
  key: string
  modifiers: TerminalModifiers
  x: number
  y: number
  touch: boolean
  sent: boolean
}

export type KeyPresses = ReturnType<typeof useKeyPresses>

// A finger that moves further than this scrolls the keys.
const slop = 6
const repeatDelay = 400
const repeatInterval = 80

const outside = (element: HTMLElement, { clientX, clientY }: PointerEvent) => {
  const box = element.getBoundingClientRect()
  return clientX < box.left || clientX > box.right || clientY < box.top || clientY > box.bottom
}
function releaseCapture(element: HTMLElement, pointer: number) {
  if (element.hasPointerCapture(pointer)) element.releasePointerCapture(pointer)
}

/** Presses of the keys on screen: latched and held modifiers, Caps Lock, chords and repeat. */
export function useKeyPresses(terminal: {
  enabled(): boolean
  /** The latched modifiers, which the next key takes. */
  modifiers(): TerminalModifiers
  setModifiers(value: TerminalModifiers): void
  send(key: string, modifiers?: TerminalModifiers): void
}) {
  const caps = ref(false)
  const heldModifiers = shallowReactive(new Map<number, HeldModifier>())
  let held: HeldKey | undefined
  let repeat: ReturnType<typeof setTimeout> | undefined

  const modifiers = computed(() => {
    const value = { ...terminal.modifiers() }
    for (const { modifier, previous } of heldModifiers.values()) value[modifier] = !previous
    return value
  })
  const latch = (modifier: keyof TerminalModifiers, value: boolean) =>
    terminal.setModifiers({ ...terminal.modifiers(), [modifier]: value })
  const typed = (key: string) => (caps.value && /^[a-z]$/.test(key) ? key.toUpperCase() : key)

  function send(key: string, chord?: TerminalModifiers) {
    if (!terminal.enabled()) return
    const modifier = modifierKeys[key]
    if (key === 'CapsLock') caps.value = !caps.value
    else if (modifier) latch(modifier, !terminal.modifiers()[modifier])
    else {
      for (const press of heldModifiers.values()) press.used = true
      terminal.send(key, chord)
    }
  }
  function sendHeld(press: HeldKey) {
    press.sent = true
    send(press.key, press.modifiers)
  }
  function repeatAfter(press: HeldKey, delay: number) {
    repeat = setTimeout(() => {
      sendHeld(press)
      repeatAfter(press, repeatInterval)
    }, delay)
  }
  function releaseKey() {
    clearTimeout(repeat)
    if (!held) return
    const { target, pointer } = held
    held = undefined
    releaseCapture(target, pointer)
  }
  function releaseModifier(pointer: number, cancelled = false) {
    const press = heldModifiers.get(pointer)
    if (!press) return
    heldModifiers.delete(pointer)
    releaseCapture(press.target, pointer)
    if (cancelled && !press.used) latch(press.modifier, press.previous)
  }
  function cancelPointer({ pointerId }: PointerEvent) {
    releaseModifier(pointerId, true)
    if (held?.pointer === pointerId) releaseKey()
  }
  function cancel() {
    for (const pointer of [...heldModifiers.keys()]) releaseModifier(pointer, true)
    releaseKey()
  }

  function pointerdown(event: PointerEvent, key: string) {
    if (event.button !== 0 || !terminal.enabled()) return
    event.preventDefault()
    event.stopPropagation()
    releaseKey()
    const target = event.currentTarget as HTMLElement
    const modifier = modifierKeys[key]
    if (modifier) {
      const previous = modifiers.value[modifier]
      heldModifiers.set(event.pointerId, { target, modifier, previous, used: false })
      target.setPointerCapture(event.pointerId)
      latch(modifier, !previous)
      return
    }
    // A second finger types only under a held modifier.
    if (!event.isPrimary && !heldModifiers.size) return
    held = {
      target,
      pointer: event.pointerId,
      key: typed(key),
      modifiers: { ...modifiers.value },
      x: event.clientX,
      y: event.clientY,
      touch: event.pointerType === 'touch',
      sent: false,
    }
    target.setPointerCapture(event.pointerId)
    // A touch may become a scroll: it types when it lifts, or once it has rested on the key.
    if (!held.touch) sendHeld(held)
    if (repeats(key)) repeatAfter(held, repeatDelay)
  }
  function pointermove(event: PointerEvent) {
    const modifier = heldModifiers.get(event.pointerId)
    if (modifier) {
      if (outside(modifier.target, event)) releaseModifier(event.pointerId, true)
    } else if (
      held?.pointer === event.pointerId &&
      (outside(held.target, event) ||
        (held.touch && Math.hypot(event.clientX - held.x, event.clientY - held.y) > slop))
    )
      releaseKey()
  }
  function pointerup({ pointerId }: PointerEvent) {
    releaseModifier(pointerId)
    if (held?.pointer !== pointerId) return
    if (!held.sent) sendHeld(held)
    releaseKey()
  }

  useEventListener(window, 'blur', cancel)
  useEventListener(document, 'visibilitychange', cancel)
  onScopeDispose(cancel)

  return {
    send,
    cancel,
    /** Ends every press and Caps Lock. */
    reset() {
      cancel()
      caps.value = false
    },
    /** The state a modifier or Caps Lock shows; other keys have none. */
    pressed(key: string) {
      if (key === 'CapsLock') return caps.value
      const modifier = modifierKeys[key]
      return modifier && modifiers.value[modifier]
    },
    /** What a key shows now: its symbol, or the character it would type. */
    face({ key, label, symbol }: Keycap) {
      if (symbol !== undefined) return symbol
      if (key.length > 1) return label
      return modifiers.value.shift ? shifted(typed(key)) : typed(key)
    },
    /** The listeners of a key's button. */
    on: (key: string) => ({
      pointerdown: (event: PointerEvent) => pointerdown(event, key),
      pointermove,
      pointerup,
      pointercancel: cancelPointer,
      lostpointercapture: cancelPointer,
      // A press by keyboard or assistive technology has no pointer.
      click: (event: MouseEvent) => {
        if (event.detail === 0) send(typed(key), { ...modifiers.value })
      },
    }),
  }
}
