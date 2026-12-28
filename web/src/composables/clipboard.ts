import { isPasteShortcut } from '../utils/clipboard-shortcuts.ts'
import { beginCopyFeedback } from './copy-feedback.ts'
import { notify, noticeDuration, toastAction } from './notify.ts'
import { t } from '../plugins/i18n.ts'
import type { ProgramCopyMode } from './terminal/terminal-settings.ts'
import { clipboardHtml } from '../utils/clipboard-formats.ts'

const MAX_COPY_BYTES = 1024 * 1024
const COPY_GESTURE_MS = 3000
let borrowingFocus = false
/** A copy is passing focus through its own field and back: nothing lost or gained it. */
export const clipboardBorrowingFocus = () => borrowingFocus

function captureSelection(document: Document) {
  const selection = document.getSelection()
  const ranges = selection
    ? Array.from({ length: selection.rangeCount }, (_, index) =>
        selection.getRangeAt(index).cloneRange(),
      )
    : []
  // An editor inside a detached window is of that window's realm, not this one's.
  const active = document.activeElement
  const previous = active && 'focus' in active ? (active as HTMLElement) : undefined
  const input =
    previous && 'selectionStart' in previous
      ? (previous as HTMLInputElement | HTMLTextAreaElement)
      : undefined
  const inputSelection = input
    ? { start: input.selectionStart, end: input.selectionEnd, direction: input.selectionDirection }
    : undefined
  return { selection, ranges, previous, input, inputSelection }
}

type CapturedSelection = ReturnType<typeof captureSelection>

function restoreSelection({
  selection,
  ranges,
  previous,
  input,
  inputSelection,
}: CapturedSelection) {
  try {
    if (previous?.isConnected) previous.focus({ preventScroll: true })
    if (
      input?.isConnected &&
      inputSelection &&
      inputSelection.start !== null &&
      inputSelection.end !== null
    ) {
      input.setSelectionRange(
        inputSelection.start,
        inputSelection.end,
        inputSelection.direction || undefined,
      )
    } else if (selection) {
      selection.removeAllRanges()
      for (const range of ranges) selection.addRange(range)
    }
  } catch {
    /* Selection may have been removed while the copy event ran. */
  }
}

function legacyCopy(document: Document, text: string, html: string): boolean {
  const area = document.createElement('textarea')
  area.value = text
  area.readOnly = true
  area.tabIndex = -1
  area.setAttribute('aria-hidden', 'true')
  Object.assign(area.style, {
    position: 'fixed',
    left: '0',
    top: '0',
    width: '1px',
    height: '1px',
    opacity: '0',
    pointerEvents: 'none',
  })
  const onCopy = (event: ClipboardEvent) => {
    if (!event.clipboardData) return
    event.clipboardData.setData('text/plain', text)
    if (html) event.clipboardData.setData('text/html', html)
    event.preventDefault()
    event.stopImmediatePropagation()
  }
  let copied = false
  try {
    const root = document.fullscreenElement || document.body
    root.append(area)
    document.addEventListener('copy', onCopy, true)
    area.focus({ preventScroll: true })
    area.select()
    copied = document.execCommand('copy')
  } catch {
    /* A secure clipboard API can still succeed when legacy copy is blocked. */
  } finally {
    document.removeEventListener('copy', onCopy, true)
    area.remove()
  }
  return copied
}

async function writeClipboard(navigator: Navigator, text: string, html: string) {
  if (!navigator.clipboard) return false
  try {
    if (html)
      await navigator.clipboard.write([
        new ClipboardItem({
          'text/plain': new Blob([text], { type: 'text/plain' }),
          'text/html': new Blob([html], { type: 'text/html' }),
        }),
      ])
    else await navigator.clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}

/**
 * A user copy works on HTTP as well as secure origins. Never read the clipboard. With `quiet`, a
 * refused copy is left to the caller to report.
 */
export async function copyText(
  text: string,
  formats: Record<string, string> = {},
  { quiet = false, document = globalThis.document }: { quiet?: boolean; document?: Document } = {},
): Promise<boolean> {
  const report = beginCopyFeedback()
  const feedback = (kind: 'copied' | 'failed') => {
    if (kind === 'copied' || !quiet) report(kind)
  }
  if (!text || new TextEncoder().encode(text).length > MAX_COPY_BYTES) {
    feedback('failed')
    return false
  }
  // Canvas's own formats ride in the copied HTML, which every system clipboard keeps.
  const html = Object.keys(formats).length ? clipboardHtml(text, formats) : ''
  const navigator = document.defaultView?.navigator ?? globalThis.navigator
  const saved = captureSelection(document)
  let copied = false
  borrowingFocus = true
  try {
    copied = legacyCopy(document, text, html)
  } finally {
    restoreSelection(saved)
    borrowingFocus = false
  }
  if (!copied) copied = await writeClipboard(navigator, text, html)
  feedback(copied ? 'copied' : 'failed')
  return copied
}

function isCopyChord(event: KeyboardEvent) {
  return (
    !event.altKey &&
    ((event.code === 'KeyC' && (event.metaKey || (event.ctrlKey && event.shiftKey))) ||
      (event.key === 'Insert' && event.ctrlKey && !event.shiftKey && !event.metaKey))
  )
}

export type ClipboardNotice = 'macPaste'

interface ClipboardOptions {
  visible(): boolean
  controlsInput(): boolean
  /** The terminal's own input has the keyboard. */
  focused(): boolean
  /** What this browser has selected on the screen; '' for nothing. */
  selection(): string
  /** A press that selects in this browser instead of reaching the program. */
  selects(event: MouseEvent): boolean
  /** Whether a program's copy needs a recent copy gesture here. */
  programCopy(): ProgramCopyMode
  copyError?(value: ClipboardNotice | undefined): void
}

/**
 * What this browser copies. Its own selection needs a real gesture here; text a program copies
 * reaches the clipboard of the browser controlling the window's input, or only after a recent
 * copy gesture when the terminal setting asks for that. A copy the browser refuses (no recent
 * interaction, page in the background) waits in a notice for a click.
 */
export class TerminalClipboard {
  private gesture?: { x: number; y: number; moved: boolean; multiple: boolean; local: boolean }
  private gestureAbort?: AbortController
  private lastCopiedSelection = ''
  private copyUntil = 0
  private noticeTimer?: ReturnType<typeof setTimeout>
  private disposed = false

  private readonly surface
  private readonly options

  constructor(surface: HTMLElement, options: ClipboardOptions) {
    this.surface = surface
    this.options = options
    surface.addEventListener('mousedown', this.mouseDown, true)
    surface.addEventListener('keyup', this.keyUp, true)
    surface.addEventListener('focusout', this.focusOut)
  }

  private ready() {
    const document = this.surface.ownerDocument
    return this.options.visible() && document.hasFocus() && document.visibilityState === 'visible'
  }
  private allowProgramCopy() {
    this.copyUntil =
      this.ready() && this.options.controlsInput() ? performance.now() + COPY_GESTURE_MS : 0
  }
  private copySelection() {
    if (!this.ready()) return false
    const text = this.options.selection()
    if (!text) return false
    this.copyUntil = 0
    this.lastCopiedSelection = text
    void this.copy(text)
    return true
  }
  private async copy(text: string) {
    clearTimeout(this.noticeTimer)
    this.options.copyError?.(undefined)
    return copyText(text, {}, { document: this.surface.ownerDocument })
  }
  private async copyForProgram(text: string) {
    if (
      this.ready() &&
      (await copyText(text, {}, { quiet: true, document: this.surface.ownerDocument }))
    )
      return
    if (this.disposed) return
    notify.info(t('terminal.clipboard.programCopied'), {
      id: 'copy',
      description: text.length > 80 ? `${text.slice(0, 80)}…` : text,
      duration: noticeDuration.warning,
      actions: [
        { ...toastAction, label: t('terminal.clipboard.copy'), onClick: () => void copyText(text) },
      ],
    })
  }
  copyText(text: string): Promise<boolean> {
    return this.ready() ? this.copy(text) : Promise.resolve(false)
  }
  touchSelectionCompleted(): void {
    this.allowProgramCopy()
  }
  private notice(message: ClipboardNotice) {
    if (this.disposed) return
    clearTimeout(this.noticeTimer)
    this.options.copyError?.(message)
    this.noticeTimer = setTimeout(() => {
      this.options.copyError?.(undefined)
    }, 5000)
  }

  private noteMacPaste(event: KeyboardEvent) {
    if (
      event.type === 'keydown' &&
      event.isTrusted &&
      !event.repeat &&
      /Mac/.test(navigator.platform) &&
      event.ctrlKey &&
      !event.metaKey
    )
      this.notice('macPaste')
  }

  /** A clipboard chord: `native` leaves a paste to the browser, `sent` means a copy was made. */
  key(event: KeyboardEvent): 'sent' | 'native' | undefined {
    // The key is not sent, so that the browser's own paste event follows. Windows clipboard
    // history can supply the logical key without a physical code; images still arrive via paste.
    if (isPasteShortcut(event)) {
      this.noteMacPaste(event)
      return 'native'
    }
    if (isCopyChord(event) && event.type === 'keydown' && event.isTrusted) {
      this.allowProgramCopy()
      if (this.copySelection()) return 'sent'
    }
  }

  private mouseDown = (event: MouseEvent) => {
    if (!event.isTrusted || event.button !== 0 || !this.ready()) return
    this.copyUntil = 0
    this.gesture = {
      x: event.screenX,
      y: event.screenY,
      moved: false,
      multiple: event.detail >= 2,
      local: this.options.selects(event),
    }
    this.gestureAbort?.abort()
    const gesture = (this.gestureAbort = new AbortController())
    const { signal } = gesture
    const document = this.surface.ownerDocument
    document.addEventListener('mousemove', this.mouseMove, { capture: true, signal })
    document.addEventListener('mouseup', this.mouseUp, { signal })
    document.defaultView?.addEventListener('blur', this.reset, { signal })
  }
  private mouseMove = (event: MouseEvent) => {
    if (!event.isTrusted || !this.gesture) return
    if (Math.hypot(event.screenX - this.gesture.x, event.screenY - this.gesture.y) >= 3)
      this.gesture.moved = true
  }
  private mouseUp = (event: MouseEvent) => {
    const gesture = this.gesture
    this.reset()
    if (!event.isTrusted || event.button !== 0 || !gesture || !(gesture.moved || gesture.multiple))
      return
    if (gesture.local) this.copySelection()
    else this.allowProgramCopy()
  }
  private keyUp = (event: KeyboardEvent) => {
    if (
      event.isTrusted &&
      event.key === 'Shift' &&
      this.options.focused() &&
      this.gesture?.local &&
      this.gesture.moved &&
      this.options.selection() !== this.lastCopiedSelection
    )
      this.copySelection()
  }
  /** Ends a copy gesture in progress. */
  reset = () => {
    this.gesture = undefined
    this.gestureAbort?.abort()
    this.gestureAbort = undefined
    this.copyUntil = 0
  }
  private focusOut = (event: FocusEvent) => {
    const next = event.relatedTarget as Node | null
    if (!next || !('nodeType' in next) || !this.surface.contains(next)) this.reset()
  }

  /** Text a program in the window copied, as base64. */
  programCopy(payload: string) {
    const gesture = this.options.programCopy() === 'gesture'
    if (gesture && (!this.ready() || performance.now() > this.copyUntil)) return
    if (!this.options.controlsInput()) return
    this.copyUntil = 0
    if (
      !payload ||
      payload.length > Math.ceil(MAX_COPY_BYTES / 3) * 4 ||
      !/^[A-Za-z0-9+/]*={0,2}$/u.test(payload)
    )
      return
    try {
      const raw = atob(payload)
      if (raw.length > MAX_COPY_BYTES) return
      const text = new TextDecoder('utf-8', { fatal: true }).decode(
        Uint8Array.from(raw, (character) => character.charCodeAt(0)),
      )
      void this.copyForProgram(text)
    } catch {
      /* Invalid or oversized clipboard writes are ignored. */
    }
  }

  dispose() {
    this.disposed = true
    this.reset()
    clearTimeout(this.noticeTimer)
    this.surface.removeEventListener('mousedown', this.mouseDown, true)
    this.surface.removeEventListener('keyup', this.keyUp, true)
    this.surface.removeEventListener('focusout', this.focusOut)
  }
}
