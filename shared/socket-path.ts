// Only local pipes. Herdr names its two Windows pipes after the full marker paths.
const pipe = /^\\\\[.?]\\pipe\\(?:[a-z]:\\)?[^\\/:\x00-\x1f\x7f]+(?:\\[^\\/:\x00-\x1f\x7f]+)*$/iu
export const isNamedPipe = (value: string) => value.length <= 256 && pipe.test(value)

export function isSocketPath(value: string, platform?: NodeJS.Platform) {
  if (!value || value.length > 1000 || /[\x00-\x1f\x7f]/u.test(value)) return false
  if (isNamedPipe(value)) return !platform || platform === 'win32'
  return platform !== 'win32' && value.startsWith('/') && !value.includes(':')
}

export const isWindowsDrivePath = (value: string) => /^[A-Za-z]:[\\/]/u.test(value)

/** Herdr reports its marker to panes, but listens on a pipe named after that marker. */
export function herdrEndpoint(value: string) {
  return isWindowsDrivePath(value) ? '\\\\.\\pipe\\' + value.replaceAll('/', '\\') : value
}

export function isRuntimeSocket(runtime: 'herdr' | 'hc', value: string) {
  return isSocketPath(runtime === 'herdr' ? herdrEndpoint(value) : value)
}
