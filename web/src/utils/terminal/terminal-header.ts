// What a terminal's header shows, shared by the card and the settings preview of a touch header.

/**
 * The order the header's shortcuts take a touch header's places in; Compose and Assets go together,
 * and Record, a group of its own after them, is in the menu before they are.
 */
export const terminalHeaderOrder = [
  ['previous', 'next'],
  'keyboard',
  ['composer', 'assets'],
  'record',
  'zoom',
] as const

/** Shortcuts drawn after the others, nearest the menu. */
export const terminalHeaderTrailing = ['composer', 'assets', 'record']
