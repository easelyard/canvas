// A batch may travel only between the two connections of the original takeover.
// Losing it cancels the transfer, even if another session takes the terminal immediately.
import type { Duplex } from 'node:stream'
import { z } from 'zod'
import { idPattern, parseId } from '../../shared/ids.ts'
import { cliSettingsOf } from '../cli-permissions.ts'
import { validateInboxFile, writeInboxFile } from '../inbox.ts'
import { ByteReader, endWith, jsonLine } from '../lines.ts'
import type { Connection } from '../model.ts'
import type { Store } from '../state.ts'

const request = z.object({
  target: z.string().optional(),
  session: z.string().regex(idPattern('session')).optional(),
  files: z
    .array(z.object({ name: z.string(), size: z.number().int().nonnegative() }))
    .min(1)
    .max(64),
})

export async function serveUpload(
  store: Store,
  source: Connection,
  origin: string | undefined,
  header: Record<string, unknown>,
  socket: Duplex,
) {
  const refuse = (reason: string) => endWith(socket, { ok: false, reason })
  const parsed = request.safeParse(header)
  if (!parsed.success) return refuse('automation-invalid')
  const { target, session, files } = parsed.data
  const outbound = target !== undefined
  if (outbound !== (session !== undefined)) return refuse('automation-invalid')
  const terminalId = outbound ? parseId('terminal', target) : origin
  if (!terminalId)
    return refuse(outbound ? 'automation-target-not-found' : 'automation-no-controller')
  const records = store.automation
  const held = records.takeover({ terminalId })
  if (!held || (outbound && session !== held.sessionId))
    return refuse(outbound ? 'automation-not-taken' : 'automation-no-controller')
  const controller = records.session(held.sessionId)
  const entry = store.directory.find(terminalId)
  if (!controller || !entry) return refuse('automation-target-not-found')
  const remote = store.requireRuntime(entry.runtimeId).connection
  if (source.id !== (outbound ? controller.connectionId : remote.id))
    return refuse('automation-forbidden')
  const destination = outbound
    ? remote
    : store.get<Connection>('connection', controller.connectionId)
  if (!destination) return refuse('automation-no-session')
  if (source.id === destination.id) return refuse('automation-same-connection')
  const enabled = () =>
    cliSettingsOf(store, source).automation && cliSettingsOf(store, destination).automation
  if (!enabled()) return refuse('automation-forbidden')
  try {
    files.forEach(validateInboxFile)
  } catch {
    return refuse('automation-invalid')
  }

  const abort = new AbortController()
  const cancel = () => {
    abort.abort()
    socket.destroy()
  }
  const check = () => {
    const current = records.takeover(held)
    if (current?.sessionId !== held.sessionId || current.takenAt !== held.takenAt || !enabled())
      cancel()
  }
  if (socket.destroyed) return
  const idle = setTimeout(cancel, 5 * 60_000)
  const reader = new ByteReader(socket)
  const operation = outbound ? 'terminals.upload' : 'upload'
  store.on('change', check)
  socket.once('close', cancel)
  try {
    socket.write(jsonLine({ ok: true }))
    for (const file of files) {
      abort.signal.throwIfAborted()
      const path = await writeInboxFile(
        destination,
        file,
        reader.take(file.size),
        abort.signal,
        () => idle.refresh(),
      )
      abort.signal.throwIfAborted()
      records.active(controller, held)
      records.log.event(controller.id, held, {
        event: 'operation',
        operation,
        label: file.name,
        result: 'ok',
      })
      records.touched()
      store.publish()
      socket.write(jsonLine({ ok: true, path }))
    }
    socket.end()
  } catch {
    refuse('automation-transfer-failed')
  } finally {
    clearTimeout(idle)
    store.off('change', check)
    socket.off('close', cancel)
  }
}
