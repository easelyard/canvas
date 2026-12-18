import { sectionText } from '../../../../shared/sections.ts'
import { apiContext, isCurrentApi, segment, uuid } from '../../api/api.ts'
import { useWorkspaceStore } from '../../stores/workspace.ts'
import { t } from '../../plugins/i18n.ts'
import type { CanvasFileReference } from '../../utils/files/file-reference.ts'
import { loadCanvasFile } from '../../utils/files/file-transfer.ts'
import {
  loadNoteClipboard,
  readNoteClipboard,
  terminalNoteClipboard,
  type NoteClipboard,
} from '../../utils/notes/note-clipboard.ts'
import { previewWindowFile } from '../../utils/terminal/content-scan.ts'
import { captureRichPaste } from '../../utils/terminal/rich-paste.ts'
import { CANVAS_ASSET_TYPE, readAssetPull } from '../../utils/files/asset-transfer.ts'
import { clipboardFormat } from '../../utils/clipboard-formats.ts'
import { activateTerminalLink } from '../../utils/terminal/terminal-links.ts'
import { reportDownloadError } from '../files/downloads.ts'
import { previewRichPaste } from './rich-paste-dialog.ts'
import { focusTerminal, operable, pasteText } from './terminal-keys.ts'
import { paused, setState, type Session } from './terminal-session.ts'
import { presentSourceUrl, presentUrl } from './urls.ts'

// Files and links between this browser and the window's connection.

export const windowPath = ({ runtimeId, spaceId, windowId }: Session['resource']) =>
  `/api/runtimes/${segment(runtimeId)}/spaces/${segment(spaceId)}/windows/${segment(windowId)}`

/** This view may hand the window a file or pasted text. */
export function acceptsFile(session: Session) {
  return operable(session) && !paused(session)
}

/** Reads something from Canvas for the window, one read at a time; failures show as upload errors. */
async function readFor(
  session: Session,
  read: (signal: AbortSignal) => Promise<(() => void) | undefined>,
) {
  if (!acceptsFile(session)) {
    session.uploads.reject(t('terminal.upload.disconnected'))
    return
  }
  const context = apiContext(),
    connection = session.connection,
    controller = (session.fileRead = new AbortController())
  setState(session, { ...session.state, fileReading: true })
  try {
    const deliver = await read(AbortSignal.any([context.signal, controller.signal]))
    if (!isCurrentApi(context) || controller.signal.aborted || session.connection !== connection)
      return
    if (!acceptsFile(session)) throw new Error('terminal.upload.disconnected')
    deliver?.()
  } catch (reason) {
    if (!isCurrentApi(context) || controller.signal.aborted) return
    const message =
      reason instanceof Error &&
      (reason.message.startsWith('fileTransfer.') ||
        reason.message === 'terminal.upload.disconnected')
        ? t(reason.message)
        : t('fileTransfer.failed')
    session.uploads.reject(message)
  } finally {
    if (session.fileRead === controller) {
      session.fileRead = undefined
      setState(session, { ...session.state, fileReading: false })
    }
  }
}
/** Uploads a file that Canvas holds. */
export async function uploadReference(session: Session, reference: CanvasFileReference) {
  if (session.fileRead) return
  await readFor(session, async (signal) => {
    const file = await loadCanvasFile(reference, signal)
    return () => session.uploads.enqueue([file])
  })
}
/** Pastes a copied note: its text, and its files as uploads. */
async function pasteNote(session: Session, note: NoteClipboard) {
  if (session.fileRead) {
    session.uploads.reject(t('panels.file.uploadBusy'))
    return
  }
  await readFor(session, async (signal) => {
    const { files, parts } = await loadNoteClipboard(note, (reference) =>
      loadCanvasFile(reference, signal),
    )
    return () => {
      for (const [i, part] of parts.entries())
        if (typeof part === 'string') parts[i] = sectionText(part)
      if (!files.length) return pasteText(session, parts.join(''))
      // File-only clipboard selections retain separate path pastes for agents.
      const paste = terminalNoteClipboard({ files, parts })
      session.uploads.enqueue(paste.files, paste.parts)
    }
  })
}

/**
 * A paste that is more than plain text: a copied note, or rich content the user first reviews.
 * False leaves the paste to the terminal's input. `usable` is the pasting card's own check.
 */
export function receivePaste(
  session: Session,
  data: DataTransfer,
  usable: () => boolean,
  signal: AbortSignal,
): boolean {
  // A whole Asset arrives as the command that pulls it, typed and never run.
  const asset = clipboardFormat(data, CANVAS_ASSET_TYPE)
  if (asset !== undefined) {
    const pull = readAssetPull(asset)
    if (typeof pull === 'object') session.uploads.reject(t(pull.error))
    else if (pull && usable()) {
      pasteText(session, pull)
      focusTerminal(session)
    } else session.uploads.reject(t('terminal.upload.disconnected'))
    return true
  }
  const note = readNoteClipboard(data)
  if (note !== undefined) {
    if (note) void pasteNote(session, note)
    else session.uploads.reject(t('fileTransfer.failed'))
    return true
  }
  const model = captureRichPaste(data)
  if (!model) return false
  if (!usable()) {
    session.uploads.reject(t('terminal.upload.disconnected'))
    return true
  }
  const connection = session.connection
  session.pastePreview?.()
  const dismiss = previewRichPaste(
    model,
    signal,
    (result) => {
      if (session.connection !== connection || !usable()) {
        session.uploads.reject(t('terminal.upload.disconnected'))
        return
      }
      if (result.files.length) session.uploads.enqueue(result.files, result.parts)
      else if (result.preview) {
        pasteText(session, result.preview)
        focusTerminal(session)
      }
    },
    () => {
      if (session.pastePreview === dismiss) session.pastePreview = undefined
    },
  )
  session.pastePreview = dismiss
  return true
}

/**
 * What a click on a link opens. Terminal output controls link text, so a public address opens
 * only after showing the real URL; a local one is forwarded from the connection; a file is previewed.
 */
export function openTerminalLink(session: Session, uri: string) {
  activateTerminalLink(uri, {
    openWeb: (url) => presentUrl({ id: uuid(), url, forwarded: false }),
    forwardWeb: (url) => {
      const connectionId = useWorkspaceStore().runtimes.find(
        (runtime) => runtime.id === session.resource.runtimeId,
      )?.connectionId
      if (connectionId)
        void presentSourceUrl(connectionId, url, apiContext()).catch(reportDownloadError)
      else reportDownloadError(new Error(t('terminal.connection.removed')))
    },
    openFile: (path) => {
      if (session.fileLink) return
      const opening = (session.fileLink = previewWindowFile(
        windowPath(session.resource),
        path,
        apiContext(),
      )
        .catch(reportDownloadError)
        .finally(() => {
          if (session.fileLink === opening) session.fileLink = undefined
        }))
    },
  })
}
