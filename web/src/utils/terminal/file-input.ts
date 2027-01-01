import { t } from '../../plugins/i18n.ts'
import { hasFileTransfer, readFileTransfer } from '../browser-file-input.ts'
import { fileSteps, type TerminalUploads } from './uploads.ts'

export function preventFileNavigation(event: DragEvent) {
  if (!hasFileTransfer(event.dataTransfer)) return
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'none'
}

/** Capture files before the terminal's input pastes fallback text; plain text stays with it. */
export function bindFileInput(
  host: HTMLElement,
  uploads: TerminalUploads,
  dragging: (value: boolean) => void,
  mixedPaste: (data: DataTransfer) => boolean,
) {
  const accept = (data: DataTransfer | null) => {
    const { files, error } = readFileTransfer(data)
    if (error)
      uploads.reject(
        t(
          error === 'folders' ? 'terminal.upload.foldersUnsupported' : 'terminal.upload.unreadable',
        ),
      )
    else uploads.enqueue(fileSteps(files))
  }
  const receivePaste = (event: Event, data: DataTransfer | null) => {
    const mixed = !!data && mixedPaste(data)
    if (!mixed && !hasFileTransfer(data)) return
    event.preventDefault()
    event.stopImmediatePropagation()
    if (!mixed) accept(data)
  }
  const paste = (event: ClipboardEvent) => receivePaste(event, event.clipboardData)
  // Android IMEs may deliver clipboard content only through beforeinput.
  const beforeInput = (event: InputEvent) => {
    if (event.inputType === 'insertFromPaste' && event.dataTransfer)
      receivePaste(event, event.dataTransfer)
  }
  const over = (event: DragEvent) => {
    if (!hasFileTransfer(event.dataTransfer)) return
    event.preventDefault()
    event.stopPropagation()
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
    dragging(true)
  }
  const leave = (event: DragEvent) => {
    if (event.relatedTarget instanceof Node && host.contains(event.relatedTarget)) return
    dragging(false)
  }
  const drop = (event: DragEvent) => {
    if (!hasFileTransfer(event.dataTransfer)) return
    event.preventDefault()
    event.stopImmediatePropagation()
    dragging(false)
    accept(event.dataTransfer)
  }
  const listening = new AbortController()
  const { signal } = listening
  host.addEventListener('paste', paste, { capture: true, signal })
  host.addEventListener('beforeinput', beforeInput, { capture: true, signal })
  host.addEventListener('dragenter', over, { signal })
  host.addEventListener('dragover', over, { signal })
  host.addEventListener('dragleave', leave, { signal })
  host.addEventListener('drop', drop, { capture: true, signal })
  return () => {
    listening.abort()
    dragging(false)
  }
}
