import type { WindowMetadata } from '../../../../shared/window-metadata.ts'
import type { RuntimeResource } from '../../api/types.ts'

export type LiveWindowMetadata = WindowMetadata | null

/** A failed or pending discovery cannot prove that a native window is closed. */
export function windowIsClosed(
  runtime: RuntimeResource | undefined,
  windowId: string,
  live?: LiveWindowMetadata,
) {
  return (
    live === null ||
    (!!runtime &&
      !live &&
      runtime.status === 'online' &&
      !runtime.error &&
      !runtime.spaces.some((space) => space.windows.some((window) => window.id === windowId)))
  )
}

/** A listing may supersede only metadata published before its read began. */
export function metadataAfterListing(
  current: ReadonlyMap<string, LiveWindowMetadata>,
  publishedAt: ReadonlyMap<string, number>,
  listings: readonly Pick<RuntimeResource, 'id' | 'readAt'>[],
) {
  const readAt = new Map(listings.map((listing) => [listing.id, listing.readAt]))
  return new Map(
    [...current].filter(([key]) => {
      const read = readAt.get(key.slice(0, key.indexOf('/')))
      return read === undefined || (publishedAt.get(key) ?? 0) > read
    }),
  )
}

/** The listings that are news: a push and a request may overtake each other. */
export function newerListings(
  held: readonly RuntimeResource[],
  incoming: readonly RuntimeResource[],
): RuntimeResource[] {
  return incoming.filter(
    (listing) => !held.some((known) => known.id === listing.id && known.readAt > listing.readAt),
  )
}

/** Live endpoint metadata wins over a listing read before it. */
export function mergeLiveResources(
  runtimes: readonly RuntimeResource[],
  metadata: ReadonlyMap<string, LiveWindowMetadata>,
): RuntimeResource[] {
  return runtimes.map((runtime) => ({
    ...runtime,
    spaces: runtime.spaces.map((space) => ({
      ...space,
      windows: space.windows
        .filter((window) => metadata.get(`${runtime.id}/${window.id}`) !== null)
        .map((window) => {
          const live = metadata.get(`${runtime.id}/${window.id}`)
          if (!live) return window
          return {
            ...live,
            terminalId: window.terminalId,
            panes: live.panes.map((pane) => ({
              ...pane,
              // A pane the server has no title for yet keeps the listed one.
              terminalTitle:
                pane.terminalTitle ??
                window.panes.find((previous) => previous.id === pane.id)?.terminalTitle,
            })),
          }
        }),
    })),
  }))
}
