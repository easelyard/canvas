// Where a connection's window is now, as every list names it: a window that is listed, its
// connection alone, or a connection that is gone. A place is said one way wherever it is shown, as
// a PlaceLink in a list and as text inside a sentence, so its names, its icon and its link never
// differ from one feature to the next.
import { readableName } from '../../../../shared/automation.ts'
import { t } from '../../plugins/i18n.ts'
import { useWorkspaceStore } from '../../stores/workspace.ts'
import type { PlaceNames } from '../../utils/files/provenance.ts'
import type { WindowReveal } from '../canvas/scene/reveal.ts'

export type WindowPlace =
  | { kind: 'removed' }
  | { kind: 'connection'; name: string }
  | {
      kind: 'terminal'
      runtimeId: string
      windowId: string
      name: string
      window: string
    }

/** What a place is in a PlaceLink: its icon, its names, and where it goes while it is open. */
export interface PlaceLinkLabel {
  icon: string
  label: string
  go?: () => void
}

/** One icon per kind of place, fixed wherever a place is shown. */
const placeIcons = {
  terminal: 'i-lucide-square-terminal',
  connection: 'i-lucide-server',
  removed: 'i-lucide-unplug',
} as const

export function useWindowPlace() {
  const workspace = useWorkspaceStore()
  return function place(
    target:
      { runtimeId: string; windowId?: string; connectionId?: string } | { connectionId: string },
  ): WindowPlace {
    // A target naming a Runtime wins: a session keeps both ids, and its window is the precise place.
    if ('runtimeId' in target) {
      const runtime = workspace.runtimes.find((item) => item.id === target.runtimeId)
      const connection = workspace.connections.find(
        (item) => item.id === (runtime?.connectionId ?? target.connectionId),
      )
      if (!connection) return { kind: 'removed' }
      if (runtime) {
        const resource = workspace.resources.find((item) => item.id === runtime.id)
        const window =
          target.windowId &&
          resource?.spaces
            .flatMap((space) => space.windows)
            .find((item) => item.id === target.windowId)
        if (window)
          return {
            kind: 'terminal',
            runtimeId: runtime.id,
            windowId: window.id,
            name: `${connection.name} / ${runtime.name}`,
            window: window.name,
          }
      }
      return { kind: 'connection', name: connection.name }
    }
    const connection = workspace.state?.connections.find((item) => item.id === target.connectionId)
    return connection ? { kind: 'connection', name: connection.name } : { kind: 'removed' }
  }
}

/**
 * The names a place is shown with: a window as it is now while it is open; once it is gone, the
 * names a record of it kept, which still say where it was; else its connection's, or none at all.
 */
function shownNames(place: WindowPlace, remembered?: PlaceNames): PlaceNames | undefined {
  if (place.kind === 'terminal') return { connection: place.name, window: place.window }
  if (place.kind === 'connection') return { connection: place.name }
  return remembered
}

const namesText = (names: PlaceNames) =>
  [names.connection, names.window].filter(Boolean).join(' › ')

/**
 * The names a place says itself: a window's connection and name, or its connection's alone. A
 * connection since removed says none, so nothing can be taken as said twice.
 */
export function placeNamesOf(place: WindowPlace | undefined): PlaceNames | undefined {
  return place && shownNames(place)
}

/**
 * A name as a sentence says it: made readable, then isolated from the text around it, so no name
 * a program chose can reorder the rest of the sentence.
 */
export const sentenceName = (text: string) => `\u2068${readableName(text)}\u2069`

/** A place as a sentence says it, for a request or a notice that names where it is. */
export function placeText(place: WindowPlace, remembered?: PlaceNames): string {
  const names = shownNames(place, remembered)
  return names ? sentenceName(namesText(names)) : t('assets.removed')
}

/** A place as a list shows it: a link to the window while it is open, a plain name after. */
export function placeLabel(
  reveal: Pick<WindowReveal, 'goToWindow'>,
  place: WindowPlace,
  remembered?: PlaceNames,
): PlaceLinkLabel {
  const names = shownNames(place, remembered)
  return {
    icon: placeIcons[place.kind],
    label: names ? namesText(names) : t('assets.removed'),
    go:
      place.kind === 'terminal'
        ? () =>
            reveal.goToWindow({
              runtimeId: place.runtimeId,
              windowId: place.windowId,
            })
        : undefined,
  }
}
