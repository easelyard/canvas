import parse from 'semver/functions/parse.js'

/** A patch keeps the browser contract. A minor can extend it in either direction. */
export function compatibility(web: string, server: string) {
  if (server === 'development' || web === 'development') return 'compatible'
  const client = parse(web)
  const host = parse(server)
  if (!client || !host || client.major !== host.major) return 'incompatible'
  return client.minor === host.minor ? 'compatible' : 'warning'
}
