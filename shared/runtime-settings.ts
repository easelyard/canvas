// What a runtime's session name may be, shared by the server's schema and the connection editor.
// The editor refuses before its first request exactly what the server would reject, so the two
// rules cannot drift. A session names a herdr workspace; Canvas never reads it itself.

/** The longest session name the server stores. */
const sessionMax = 64

/** A herdr session name: letters, digits, dots, dashes or underscores; never a relative path. */
export function isRuntimeSession(value: string) {
  return (
    value.length > 0 &&
    value.length <= sessionMax &&
    /^[a-zA-Z0-9_.-]+$/u.test(value) &&
    value !== '.' &&
    value !== '..'
  )
}
