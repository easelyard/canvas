// Whether a path belongs to this account and to nobody else. POSIX has a uid and mode bits for it;
// on Windows Node reports neither, and the ACL of the user profile keeps other accounts out.
import type { Stats } from 'node:fs'

export const windows = process.platform === 'win32'

/** Owned by the account running Canvas. */
export const owned = (info: Stats, platform = process.platform) =>
  platform === 'win32' || info.uid === process.getuid?.()

/** Not writable by other accounts: `mask` names the mode bits that would let them. */
export const sealed = (info: Stats, mask = 0o002, platform = process.platform) =>
  platform === 'win32' || !(info.mode & mask)
