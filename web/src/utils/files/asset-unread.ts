// What this browser has read: for each Asset, the change time it had when it was last opened. The
// server's mark is the truth; this only closes the gap until the list hears the mark was made, so
// a row stops being unread the moment it is opened, and comes back when the Asset changes again.
export type AssetReadMarks = ReadonlyMap<string, number>

/** The marks with this Asset read at the revision the browser opened. */
export function readMark(marks: AssetReadMarks, id: string, updatedAt: number): AssetReadMarks {
  if (marks.get(id) === updatedAt) return marks
  const next = new Map(marks)
  next.set(id, updatedAt)
  return next
}

/** Unread until this browser has opened the very revision the server marks unread. */
export function unreadAfterRead(
  asset: { id: string; unread: boolean; updatedAt: number },
  marks: AssetReadMarks,
) {
  return asset.unread && marks.get(asset.id) !== asset.updatedAt
}
