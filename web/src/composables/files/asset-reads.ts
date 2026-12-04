// The browser's own read marks: one set, whichever list or card opened the Asset.
import { shallowRef } from 'vue'
import type { AssetView } from '../../../../shared/assets'
import { readMark, unreadAfterRead, type AssetReadMarks } from '../../utils/files/asset-unread'

const marks = shallowRef<AssetReadMarks>(new Map())

/** The Asset was opened at the revision it had: its row stops being unread. */
export function markAssetRead(id: string, updatedAt?: number) {
  if (updatedAt !== undefined) marks.value = readMark(marks.value, id, updatedAt)
}

/** Whether an Asset still reads as unread here: unread on the server, and not opened since. */
export function assetUnread(asset: Pick<AssetView, 'id' | 'unread' | 'updatedAt'>) {
  return unreadAfterRead(asset, marks.value)
}
