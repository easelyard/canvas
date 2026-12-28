/** Non-secret connection fields needed by the user's external editor. */
export interface EditorAuthority {
  hostName: string
  user?: string
  port?: number
}

function ipv6Host(hostName: string) {
  // URL implements the IPv6 parser in both browser and server runtimes.
  try {
    const address = new URL(`http://[${hostName}]/`)
    return (
      address.hostname.startsWith('[') &&
      !address.username &&
      !address.password &&
      !address.port &&
      address.pathname === '/'
    )
  } catch {
    return false
  }
}
function editorHost(value: unknown) {
  if (typeof value !== 'string') throw new Error('Invalid editor host')
  const hostName = value.startsWith('[') && value.endsWith(']') ? value.slice(1, -1) : value
  if (!/^[a-z\d](?:[a-z\d._-]*[a-z\d])?$/iu.test(hostName) && !ipv6Host(hostName))
    throw new Error('Invalid editor host')
  return hostName
}
function validUser(user: unknown) {
  return user === undefined || (typeof user === 'string' && /^[a-z_][a-z\d_.-]*\$?$/iu.test(user))
}
function validPort(port: unknown) {
  return (
    port === undefined ||
    (typeof port === 'number' && Number.isInteger(port) && port >= 1 && port <= 65535)
  )
}

/** Validate once at each trust boundary, and never forward arbitrary SSH fields. */
export function sanitizeEditorAuthority(value: unknown): EditorAuthority {
  if (!value || typeof value !== 'object') throw new Error('Invalid editor address')
  const input = value as Partial<EditorAuthority>
  const hostName = editorHost(input.hostName)
  const { user, port } = input
  if (!validUser(user)) throw new Error('Invalid editor user')
  if (!validPort(port)) throw new Error('Invalid editor port')
  return {
    hostName,
    ...(user === undefined ? {} : { user }),
    ...(port === undefined ? {} : { port }),
  }
}
