import { encodeKey, functionKey, modifierParameter, shifted } from './terminal-encoder.ts'

export interface TerminalModifiers {
  shift: boolean
  ctrl: boolean
  alt: boolean
  meta: boolean
}
export const emptyModifiers = (): TerminalModifiers => ({
  shift: false,
  ctrl: false,
  alt: false,
  meta: false,
})
export const hasModifiers = (modifiers: Partial<TerminalModifiers>) =>
  !!(modifiers.shift || modifiers.ctrl || modifiers.alt || modifiers.meta)

/** The input method or the layout owns this key: its text, if any, arrives as input of its own. */
export function inputMethodKey(event: KeyboardEvent) {
  return (
    event.isComposing ||
    event.keyCode === 229 ||
    ['Process', 'Dead', 'AltGraph'].includes(event.key) ||
    event.getModifierState('AltGraph')
  )
}

interface PhysicalKey {
  key: string
  shiftKey?: boolean
  ctrlKey?: boolean
  altKey?: boolean
  metaKey?: boolean
}

/** The platform's select-all is not a key for the window. */
function selectAll(event: PhysicalKey, platform: string) {
  return (
    /Mac/.test(platform) &&
    event.metaKey &&
    !event.ctrlKey &&
    !event.altKey &&
    !event.shiftKey &&
    event.key.toLowerCase() === 'a'
  )
}

/** Native third-level text entry, including browsers without AltGraph. */
function thirdLevelText(event: PhysicalKey, printable: boolean, platform: string) {
  return (
    printable &&
    !event.metaKey &&
    event.altKey &&
    ((/Mac/.test(platform) && !event.ctrlKey) || (/Win/.test(platform) && event.ctrlKey))
  )
}

/** A plain key with no modifier the window acts on: the browser or the layout keeps it. */
function plainKey(event: PhysicalKey, virtual: Partial<TerminalModifiers>, printable: boolean) {
  return (
    !hasModifiers(virtual) &&
    !event.ctrlKey &&
    !event.altKey &&
    !event.metaKey &&
    !(event.shiftKey && !printable) &&
    !/^F([1-9]|1[0-2])$/.test(event.key)
  )
}

/** Caps Lock raises a letter's text, not its control code: Ctrl+C under Caps Lock is Ctrl+C,
 * and only Shift makes it Ctrl+Shift+C. */
function shortcutKey(
  event: PhysicalKey,
  virtual: Partial<TerminalModifiers>,
  modifiers: TerminalModifiers,
  printable: boolean,
) {
  if (printable && virtual.shift && !event.shiftKey) return shifted(event.key)
  if (modifiers.ctrl && !modifiers.shift && /^[A-Z]$/.test(event.key))
    return event.key.toLowerCase()
  return event.key
}

const BASIC_KEYS: Record<string, number> = { Tab: 9, Enter: 13, Backspace: 127, Escape: 27 }

/** DOM key values already include the physical layout, Shift and Caps Lock. */
export function terminalShortcut(
  event: PhysicalKey,
  virtual: Partial<TerminalModifiers> = {},
  platform = '',
): string {
  if (selectAll(event, platform)) return ''
  const printable = [...event.key].length === 1
  // Preserve native third-level text entry, including browsers without AltGraph.
  if (thirdLevelText(event, printable, platform)) return ''
  const modifiers = {
    shift: !!(virtual.shift || event.shiftKey),
    ctrl: !!(virtual.ctrl || event.ctrlKey),
    alt: !!(virtual.alt || event.altKey),
    meta: !!(virtual.meta || event.metaKey),
  }
  if (plainKey(event, virtual, printable)) return ''
  const key = shortcutKey(event, virtual, modifiers, printable)
  const modifier = modifierParameter(modifiers)
  if (printable) return `\x1b[${key.codePointAt(0)};${modifier}u`
  if (key === 'Tab' && modifiers.shift && !modifiers.ctrl && !modifiers.alt && !modifiers.meta)
    return '\x1b[Z'
  if (BASIC_KEYS[key] && modifier > 1) return `\x1b[${BASIC_KEYS[key]};${modifier}u`
  return functionKey(key, modifier) ?? ''
}

/**
 * The bytes for a key pressed on the built-in keyboard, or for one character typed while its
 * modifiers are latched: exactly what that key sends from a physical keyboard. The server's
 * terminal engine encodes the chord for the program's own keyboard mode.
 */
export function pressedKey(key: string, modifiers: Partial<TerminalModifiers> = {}): string {
  const printable = [...key].length === 1
  const event = {
    key: printable && modifiers.shift ? shifted(key) : key,
    shiftKey: !!modifiers.shift,
    ctrlKey: !!modifiers.ctrl,
    altKey: !!modifiers.alt,
    metaKey: !!modifiers.meta,
  }
  return terminalShortcut(event) || encodeKey({ ...event, code: '' }) || ''
}
