// Image tiles show the image itself, asked for only once a tile is in view. A media ticket per
// content serves every tile showing it while the ticket lasts, so the browser fetches it once.
import { watch } from 'vue'
import { blobUrl } from '../../../../shared/blob-url.ts'
import { apiContext, apiRevision } from '../../api/api.ts'
import { mediaTicket } from './media.ts'

const tickets = new Map<string, { url: Promise<string>; expiresAt: number }>()
// Tickets belong to the session that asked for them.
watch(apiRevision, () => tickets.clear())
// A ticket this close to its end is not handed out again.
const MARGIN_MS = 60_000

export function thumbnailUrl(file: { hash: string; filename: string }, context = apiContext()) {
  const key = `${context.base}\n${file.hash}`
  const kept = tickets.get(key)
  if (kept && kept.expiresAt - Date.now() > MARGIN_MS) return kept.url
  const entry = {
    expiresAt: Infinity,
    url: mediaTicket(blobUrl(file), false, context).then(
      (ticket) => {
        entry.expiresAt = ticket.expiresAt
        return ticket.url
      },
      (reason: unknown) => {
        tickets.delete(key)
        throw reason
      },
    ),
  }
  tickets.set(key, entry)
  return entry.url
}
