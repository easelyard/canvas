import type { TerminalChannel } from './terminal-channels.ts'
import { z } from 'zod'
import { sectionAt, withoutSection } from '../shared/sections.ts'
import { noteContentPaste } from '../shared/paste.ts'
import type { AssetStore } from './assets.ts'
import type { Store } from './state.ts'
import type { UploadService } from './uploads.ts'

const sendSchema = z
  .object({
    id: z.string().min(1).max(100),
    composer: z.string().uuid(),
    version: z.number().int().nonnegative(),
    offset: z.number().int().nonnegative(),
  })
  .strict()

/** Send exactly the draft version the sender saw; files stream from Canvas storage, never through the browser. */
export async function sendComposer(
  store: Store,
  assets: AssetStore,
  uploads: UploadService,
  channel: { terminalId: string; socket: TerminalChannel; session: string },
  input: unknown,
) {
  const { terminalId, socket, session } = channel
  const parsed = sendSchema.safeParse(input)
  const raw =
    input && typeof input === 'object' && 'id' in input && typeof input.id === 'string'
      ? input.id.slice(0, 100)
      : ''
  const id = parsed.success ? parsed.data.id : raw
  const fail = (error: string) => {
    if (socket.readyState === 1)
      socket.send({
        type: 'upload-progress',
        id,
        state: 'failed',
        transferred: 0,
        total: 0,
        error,
      })
  }
  if (!parsed.success) {
    fail('invalidRequest')
    return
  }
  const target = { terminalId },
    composer = store.contents.composer(target)
  if (
    !composer ||
    composer.id !== parsed.data.composer ||
    composer.version !== parsed.data.version ||
    parsed.data.offset > composer.content.length
  ) {
    fail('draftChanged')
    return
  }
  const section = sectionAt(composer.content, parsed.data.offset)
  const { files, parts } = noteContentPaste(section.text)
  if (!parts.some((part) => typeof part !== 'string' || part.trim())) {
    fail('draftEmpty')
    return
  }
  const owned = new Map(store.contents.attachments(composer.id).map((asset) => [asset.id, asset]))
  const stored = []
  for (const assetId of files) {
    const asset = owned.get(assetId)
    if (!asset) {
      fail('fileMissing')
      return
    }
    stored.push({
      name: asset.filename,
      size: asset.size,
      open: () => assets.readBlob(asset.hash, asset.size),
    })
  }
  const { connection, runtime } = store.requireRuntime(
    store.directory.require(terminalId).runtimeId,
  )
  const current = () => {
    const draft = store.contents.composer(target)
    return draft?.id === composer.id && draft.version === composer.version
  }
  return uploads.sendStored(connection, runtime, terminalId, socket, session, {
    id,
    files: stored,
    parts,
    current,
    delivered: () => {
      // Delivery already happened; a newer draft or storage failure only leaves the draft in place.
      try {
        // Keep file ownership through undo/redo, exactly like cutting a capsule.
        if (current())
          store.contents.updateComposer(target, withoutSection(composer.content, section))
      } catch (error) {
        console.error('Composer delivered but could not be cleared', error)
      }
    },
  })
}
