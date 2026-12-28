import type { AssetStore, AttachmentUpload } from './assets.ts'
import type { AttachmentContext } from './model.ts'
import type { Store } from './state.ts'

/** A browser file becomes persistent only after all bytes are committed to a still-valid owner. */
export async function receiveFile(
  store: Store,
  assets: AssetStore,
  request: Request,
  upload: {
    input: { filename: string; size: number }
    context: AttachmentContext
    valid: () => boolean
    session: string
  },
) {
  const { input, context, valid, session } = upload
  const controller = new AbortController(),
    reader = request.body?.getReader()
  const abort = () => {
    controller.abort()
    void reader?.cancel().catch(() => {})
  }
  const check = () => {
    if (!store.access.hasSession(session) || !valid()) abort()
  }
  request.signal.addEventListener('abort', abort, { once: true })
  store.on('sessions', check)
  store.on('change', check)
  store.once('close', abort)
  let begun: AttachmentUpload | undefined
  try {
    if (request.signal.aborted) abort()
    check()
    controller.signal.throwIfAborted()
    begun = await assets.begin(input)
    while (reader) {
      controller.signal.throwIfAborted()
      const chunk = await reader.read()
      if (chunk.done) break
      check()
      controller.signal.throwIfAborted()
      await begun.write(chunk.value)
    }
    check()
    controller.signal.throwIfAborted()
    return await begun.complete(context, controller.signal)
  } catch (error) {
    await begun?.abort()
    throw error
  } finally {
    request.signal.removeEventListener('abort', abort)
    store.off('sessions', check)
    store.off('change', check)
    store.off('close', abort)
    await reader?.cancel().catch(() => {})
    reader?.releaseLock()
  }
}
