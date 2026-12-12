/** A document view may read only paths inside its current capture's resource root. */
export function documentLocation(href: string) {
  try {
    const current = new URL(href),
      path = current.searchParams.get('path') || ''
    if (
      !/\/api\/document\/[A-Za-z0-9_-]{43}\/$/u.test(current.pathname) ||
      !path ||
      path.length > 16384
    )
      return
    const root = new URL(current.pathname.replace(/\/api\/document\//u, '/api/capture/'), current)
    const connection = new URL(path.replace(/^\//u, ''), root)
    if (
      connection.origin !== root.origin ||
      !connection.pathname.startsWith(root.pathname) ||
      connection.username ||
      connection.password
    )
      return
    const filename = decodeURIComponent(connection.pathname.split('/').at(-1) || '')
    const raw = new URL(connection)
    raw.searchParams.set('canvas', 'raw')
    const download = new URL(connection)
    download.searchParams.set('canvas', 'download')
    return {
      connection,
      raw,
      download,
      filename,
      resources: { root: root.href, document: connection.href },
    }
  } catch {
    return
  }
}
