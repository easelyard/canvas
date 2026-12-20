import type { WindowMetadata } from '../../../../shared/window-metadata.ts'
import type { RuntimeSnapshot } from '../../api/types.ts'

export type LiveWindowMetadata = WindowMetadata | null

/** A listing may supersede only metadata published before its read began. */
export function metadataAfterListing(
  current: ReadonlyMap<string, LiveWindowMetadata>,
  publishedAt: ReadonlyMap<string, { runtimeId: string; at: number }>,
  listings: readonly Pick<RuntimeSnapshot, 'id' | 'readAt'>[],
) {
  const readAt = new Map(listings.map((listing) => [listing.id, listing.readAt]))
  return new Map(
    [...current].filter(([key]) => {
      const published = publishedAt.get(key)
      if (!published) return false
      const read = readAt.get(published.runtimeId)
      return read === undefined || published.at > read
    }),
  )
}

/** The listings that are news: a push and a request may overtake each other. */
export function newerListings(
  held: readonly RuntimeSnapshot[],
  incoming: readonly RuntimeSnapshot[],
): RuntimeSnapshot[] {
  return incoming.filter(
    (listing) => !held.some((known) => known.id === listing.id && known.readAt > listing.readAt),
  )
}

/** Live endpoint metadata wins over a listing read before it. */
export function mergeLiveTopology(
  runtimes: RuntimeSnapshot[],
  metadata: ReadonlyMap<string, LiveWindowMetadata>,
): RuntimeSnapshot[] {
  if (!metadata.size) return runtimes
  return runtimes.map((runtime) => ({
    ...runtime,
    spaces: runtime.spaces.map((space) => ({
      ...space,
      terminals: space.terminals
        .filter((window) => metadata.get(window.id) !== null)
        .map((window) => {
          const live = metadata.get(window.id)
          if (!live) return window
          return {
            ...live,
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
