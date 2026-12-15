import { posix, win32 } from 'node:path'
import { isWindowsDrivePath } from '../shared/socket-path.ts'

export function directoryPath(value: unknown): string {
  if (
    typeof value !== 'string' ||
    Buffer.byteLength(value, 'utf8') > 8192 ||
    Buffer.from(value, 'utf8').toString('utf8') !== value ||
    /[\x00-\x1f\x7f]/u.test(value)
  )
    throw new Error('Invalid directory path')
  if (isWindowsDrivePath(value)) return win32.normalize(value)
  if (posix.isAbsolute(value)) return posix.normalize(value)
  throw new Error('Invalid directory path')
}
