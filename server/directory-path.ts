import { RequestError } from './errors.ts'
import { posix, win32 } from 'node:path'
import { isAbsolutePath, isWindowsDrivePath } from '../shared/machine-path.ts'

export function directoryPath(value: unknown): string {
  if (!isAbsolutePath(value) || !value.isWellFormed())
    throw new RequestError(400, 'Invalid directory path')
  return (isWindowsDrivePath(value) ? win32 : posix).normalize(value)
}
