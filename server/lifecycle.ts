// What ends for a Connection when it is deleted or reconfigured: watches, titles, found endpoints.
import { forgetEndpoints } from './runtime-endpoints.ts'

const releases = new Set<(connectionId?: string) => void>()

export function onRelease(release: (connectionId?: string) => void) {
  releases.add(release)
}

export function releaseConnection(connectionId?: string) {
  for (const release of releases) release(connectionId)
  forgetEndpoints(connectionId)
}
