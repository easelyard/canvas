// Which way ← and → step a preview through its folder's files, if they do: only when the key is not
// another control's. A field, a player, a menu or a slider uses the arrows itself, and so does text
// being selected or a box that scrolls sideways; a key something already handled is theirs too.

/** What a step reads of a key press. */
export interface StepKey {
  key: string
  altKey: boolean
  ctrlKey: boolean
  metaKey: boolean
  shiftKey: boolean
  defaultPrevented: boolean
  isComposing: boolean
  target: EventTarget | null
}

/** Elements whose own keys include ← and →: text, media, and the ARIA widgets that move by them. */
export const arrowControls = [
  'input',
  'textarea',
  'select',
  'audio',
  'video',
  '[contenteditable]:not([contenteditable="false"])',
  ...[
    'slider',
    'spinbutton',
    'scrollbar',
    'textbox',
    'combobox',
    'listbox',
    'option',
    'menu',
    'menubar',
    'menuitem',
    'menuitemcheckbox',
    'menuitemradio',
    'radiogroup',
    'radio',
    'tablist',
    'tab',
    'tree',
    'treeitem',
    'grid',
    'gridcell',
  ].map((role) => `[role="${role}"]`),
].join(', ')

/** Whether `element` or a box around it scrolls sideways, where the arrows move the text. */
export function scrollsSideways(element: Element): boolean {
  for (let box: Element | null = element; box; box = box.parentElement) {
    const overflow = getComputedStyle(box).overflowX
    if ((overflow === 'auto' || overflow === 'scroll') && box.scrollWidth > box.clientWidth)
      return true
  }
  return false
}

/** Whether text is being selected, which shift-less arrows would collapse. */
export const selecting = () => {
  const selection = globalThis.getSelection?.()
  return !!selection && !selection.isCollapsed
}

/** −1 for the previous file, 1 for the next, or nothing when the key is not a step. */
export function stepOffset(
  event: StepKey,
  sideways: (element: Element) => boolean = scrollsSideways,
  selected: () => boolean = selecting,
): -1 | 1 | undefined {
  const offset = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : undefined
  if (
    !offset ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    event.defaultPrevented ||
    event.isComposing
  )
    return
  const target = event.target as Element | null
  if (target && typeof target.closest === 'function') {
    if (target.closest(arrowControls) || sideways(target)) return
  }
  return selected() ? undefined : offset
}

/** Stable key of one preview dialog session: sibling steps share `group`, new previews start fresh. */
export function previewDialogKey(preview?: { id: string; group?: string }): string {
  return preview ? (preview.group ?? preview.id) : ''
}

/** Whether the preview dialog waits in its compact loading pill before showing intrinsic-sized media. */
export function previewPreparing(state: {
  expanded: boolean
  sizing: boolean
  held: boolean
}): boolean {
  return !state.expanded && state.sizing && !state.held
}

/** Whether an Asset card may handle ← and → to step between sibling files. */
export function canStepAssetCard(state: {
  showingFile: boolean
  siblings: number
  mobilePreview: boolean
  editing: boolean
  blocked: boolean
  maximized: boolean
  activeInside: boolean
}): boolean {
  return (
    state.showingFile &&
    state.siblings > 1 &&
    !state.mobilePreview &&
    !state.editing &&
    !state.blocked &&
    (state.maximized || state.activeInside)
  )
}
