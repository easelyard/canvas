export interface ClipboardShortcutEvent {
  type?: string
  code?: string
  key?: string
  keyCode?: number
  which?: number
  charCode?: number
  ctrlKey?: boolean
  metaKey?: boolean
  shiftKey?: boolean
  altKey?: boolean
}

function unidentified(value: string | undefined) {
  return !value || value === 'Unidentified'
}

function insertShortcut(event: ClipboardShortcutEvent, legacy: boolean) {
  return (
    event.code === 'Insert' ||
    event.key === 'Insert' ||
    (legacy && (event.keyCode === 45 || event.which === 45))
  )
}
function legacyPaste(event: ClipboardShortcutEvent) {
  return (
    event.keyCode === 86 ||
    event.which === 86 ||
    (event.type === 'keypress' &&
      (event.charCode === 118 ||
        event.charCode === 86 ||
        event.which === 118 ||
        event.keyCode === 118))
  )
}

/** Browser paste shortcuts may have no physical code when injected by the OS. */
export function isPasteShortcut(event: ClipboardShortcutEvent): boolean {
  if (event.altKey) return false
  const legacy = unidentified(event.code) && unidentified(event.key)
  if (insertShortcut(event, legacy)) return !!event.shiftKey && !event.ctrlKey && !event.metaKey
  if (!event.ctrlKey && !event.metaKey) return false
  return event.code === 'KeyV' || event.key?.toLowerCase() === 'v' || (legacy && legacyPaste(event))
}
