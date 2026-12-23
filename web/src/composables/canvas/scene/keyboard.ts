import { useEventListener } from '@vueuse/core'
import type { CanvasScene } from './scene.ts'

const isLayer = (item: EventTarget) =>
  item instanceof Element && (item.role === 'menu' || item.role === 'dialog')

/** The keys of the page itself: Escape leaves the topmost layer, and paged browsing turns pages. */
export function useCanvasKeyboard(scene: CanvasScene) {
  const { shell, focus, layout, paging, minimapOpen } = scene
  const panelOpen = () => shell.sidebarOpen || shell.connectionsOpen

  function pageDirection(event: KeyboardEvent, target?: Element) {
    if (
      !paging.active.value ||
      shell.featurePage ||
      focus.terminal.value ||
      panelOpen() ||
      shell.menu === 'display' ||
      shell.menu === 'canvas' ||
      event.ctrlKey ||
      event.altKey ||
      event.metaKey ||
      target?.closest('input, textarea, select, button, a, [contenteditable="true"]')
    )
      return
    return paging.directions.value.find((item) => item.key === event.key)
  }

  useEventListener(window, 'keydown', (event) => {
    if (event.isComposing || event.keyCode === 229 || shell.modalOpen) return
    const target = event.target instanceof Element ? event.target : undefined
    const escape = event.key === 'Escape'
    // ProseMirror consumes Escape; from a maximized note's body it still leaves the note.
    const noteEscape = escape && !!focus.cardId.value && !!target?.closest('.note-card')
    if (event.defaultPrevented && !noteEscape) return
    // A menu, a popover or a panel closes itself.
    if (escape && event.composedPath().some(isLayer)) return
    if (minimapOpen.value) {
      if (escape) {
        event.preventDefault()
        minimapOpen.value = false
      }
      return
    }
    if (escape && layout.editing.value && !panelOpen()) {
      event.preventDefault()
      void layout.leave()
      return
    }
    // A program and a text field get their own keys.
    if (
      target?.closest('.terminal-surface') ||
      (!noteEscape && target?.closest('.note-card input, .note-card [contenteditable="true"]'))
    )
      return
    const page = pageDirection(event, target)
    if (page) {
      event.preventDefault()
      if (!event.repeat) paging.move(page.direction)
      return
    }
    if (!escape) return
    if (shell.sidebarOpen) shell.sidebarOpen = false
    else if (focus.terminal.value) void focus.restoreTerminal()
    else if (focus.cardId.value) {
      event.preventDefault()
      void focus.restoreCard()
    } else shell.connectionsOpen = false
  })
}
