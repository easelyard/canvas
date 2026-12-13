import { t } from '../../plugins/i18n'
import type { Connection, Runtime } from '../../api/types'

// What a connection and its runtimes say about themselves, in the words every surface shares:
// the transport that stands for the endpoint, the address behind it, and a runtime's own details.

const transportIcons: Record<Connection['transport'], string> = {
  local: 'i-lucide-server',
  ssh: 'i-lucide-globe',
  connect: 'i-lucide-radio',
}

/** The glyph a transport reads by, the same one the editor's transport control uses. */
export function transportIcon(transport: Connection['transport']) {
  return transportIcons[transport]
}

/** What a transport is called: Local, Remote SSH or Canvas Connect. */
export function transportLabel(transport: Connection['transport']) {
  return t(
    transport === 'local'
      ? 'app.local'
      : transport === 'ssh'
        ? 'app.remoteSsh'
        : 'app.canvasConnect',
  )
}

/**
 * The address a connection row shows: the SSH target without its scheme, or the transport's own
 * name for an endpoint that has none. A saved target may lack its scheme already.
 */
export function connectionAddress(connection: Pick<Connection, 'transport' | 'target'>) {
  if (connection.transport !== 'ssh') return transportLabel(connection.transport)
  return connection.target?.trim().replace(/^ssh:\/\//u, '') || t('app.remoteSsh')
}

/** The two runtime services, as their rows and the editor's type control name them. */
export function runtimeKind(kind: Runtime['runtime']) {
  return kind === 'hc' ? 'herdr-core' : 'herdr'
}

/** A runtime row's one line of details: its kind, then only the session and socket it has. */
export function runtimeMeta(runtime: Pick<Runtime, 'runtime' | 'herdrSession' | 'herdrSocket'>) {
  const meta = [runtimeKind(runtime.runtime)]
  const session = runtime.herdrSession?.trim()
  if (session) meta.push(`${t('app.session')} ${session}`)
  const socket = runtime.herdrSocket?.trim()
  if (socket) meta.push(`${t('app.socketPath')} ${socket}`)
  return meta.join(' · ')
}

/** A runtime's reported version, or a dash the row titles as a missing version. */
export function runtimeVersion(version?: string) {
  return version?.trim() || '—'
}
