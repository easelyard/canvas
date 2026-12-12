// A native socket a machine listens on: an absolute Unix path, or a Windows named pipe.
//
// Canvas never interprets a socket path: the machine that owns it connects, and its own runtime
// answers. What both ends must agree on is only whether the text can name a socket at all.
const pipe = /^\\\\[.?]\\pipe\\[^\\\x00-\x1f\x7f]{1,256}$/u
export const isNamedPipe = (value: string) => pipe.test(value)

export function isSocketPath(value: string) {
  if (!value || value.length > 1000 || /[\x00-\x1f\x7f]/u.test(value)) return false
  // `\\.\pipe\<name>` on Windows, which the machine's own client resolves.
  if (isNamedPipe(value)) return true
  // A Unix socket is an absolute path; a colon would make it a drive or a URL instead.
  return value.startsWith('/') && !value.includes(':')
}
