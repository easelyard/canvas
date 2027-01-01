// Two small operations behind a browser's queue: put one file into a window's machine inbox, and
// paste text into an open window at its reader's pace. The browser decides the order.
import { z } from 'zod'
import { MAX_TERMINAL_PASTE_BYTES } from '../shared/paste.ts'
import type { AssetStore } from './assets.ts'
import { RequestError } from './errors.ts'
import { validateInboxFile, writeInboxFile, type InboxFile } from './inbox.ts'
import type { Store } from './state.ts'
import type { TerminalManager } from './terminals.ts'

const pasteSchema = z
  .object({
    text: z.string().min(1).max(MAX_TERMINAL_PASTE_BYTES),
    file: z.boolean().optional(),
  })
  .strict()

function inboxError(error: unknown): RequestError {
  const message = error instanceof Error ? error.message : 'failed'
  return new RequestError(
    message === 'invalidFile' || message === 'sizeMismatch' || message === 'tooLarge' ? 400 : 409,
    message,
  )
}

/** Streams one file into the inbox of the machine the window belongs to. */
export async function receiveInboxFile(
  store: Store,
  terminalId: string,
  file: InboxFile,
  bytes: AsyncIterable<Uint8Array>,
  signal: AbortSignal,
): Promise<{ path: string }> {
  try {
    validateInboxFile(file)
  } catch {
    throw new RequestError(400, 'invalidFile')
  }
  const tab = store.directory.find(terminalId)
  if (!tab) throw new RequestError(404, 'Window not found')
  const { connection } = store.requireRuntime(tab.runtimeId)
  try {
    const path = await writeInboxFile(connection, file, bytes, signal, () => {})
    return { path }
  } catch (error) {
    throw inboxError(error)
  }
}

/** Streams a file the window's composer draft holds into the inbox of its machine. */
export async function receiveInboxAsset(
  store: Store,
  assets: AssetStore,
  terminalId: string,
  assetId: string,
  signal: AbortSignal,
): Promise<{ path: string }> {
  const tab = store.directory.find(terminalId)
  if (!tab) throw new RequestError(404, 'Window not found')
  const composer = store.contents.composer({ terminalId })
  const asset = composer
    ? store.contents.attachments(composer.id).find((item) => item.id === assetId)
    : undefined
  if (!asset) throw new RequestError(404, 'File not found')
  const { connection } = store.requireRuntime(tab.runtimeId)
  const body = await assets.readBlob(asset.hash, asset.size)
  if (!body) throw new RequestError(404, 'File not found')
  try {
    const path = await writeInboxFile(
      connection,
      { name: asset.filename, size: asset.size },
      body,
      signal,
      () => {},
    )
    return { path }
  } catch (error) {
    throw inboxError(error)
  } finally {
    body.destroy()
  }
}

/** Pastes text into an open window through the same paced input the keyboard uses. */
export async function receivePaste(
  terminals: TerminalManager,
  terminalId: string,
  input: unknown,
): Promise<void> {
  const { text, file } = pasteSchema.parse(input)
  if (Buffer.byteLength(text) > MAX_TERMINAL_PASTE_BYTES) throw new RequestError(413, 'tooLarge')
  try {
    await terminals.paste(terminalId, [{ text, file: file === true }])
  } catch (error) {
    if (error instanceof RequestError) throw error
    throw new RequestError(409, error instanceof Error ? error.message : 'failed')
  }
}
