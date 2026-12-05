// The browser's own read marks: one set, whichever surface a person acted on. The server's mark is
// the truth; this closes the gap until the list hears it was made, and says each read to the server
// once.
import { shallowRef } from 'vue'
import type { AssetView } from '../../../../shared/assets'
import { readMark, unreadAfterRead, type AssetReadMarks } from '../../utils/files/asset-unread'

const marks = shallowRef<AssetReadMarks>(new Map())
// The reads this browser has already told the server about, by revision. A mark that fails to
// reach the server is forgotten here, so the person's next action says it again.
const told = new Set<string>()
const at = (id: string, updatedAt: number) => `${id}:${updatedAt}`

/** The Asset was read at the revision it had: its row stops being unread. */
export function markAssetRead(id: string, updatedAt?: number) {
  if (updatedAt !== undefined) marks.value = readMark(marks.value, id, updatedAt)
}

/** Whether this read still has to reach the server: once for each Asset and revision. */
export function claimAssetRead(id: string, updatedAt: number) {
  const token = at(id, updatedAt)
  if (told.has(token)) return false
  told.add(token)
  return true
}
/** The read did not reach the server: the next action on the Asset says it again. */
export function forgetAssetRead(id: string, updatedAt: number) {
  told.delete(at(id, updatedAt))
}

/** Whether an Asset still reads as unread here: unread on the server, and not read since. */
export function assetUnread(asset: Pick<AssetView, 'id' | 'unread' | 'updatedAt'>) {
  return unreadAfterRead(asset, marks.value)
}
