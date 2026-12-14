// How Canvas shows where an Asset write came from: one icon per kind, and its names only where
// the Asset's place beside it does not already say them.
import type { AssetProvenance, ProvenanceKind } from '../../../../shared/assets.ts'

export const provenanceIcons: Record<ProvenanceKind, string> = {
  upload: 'i-lucide-upload',
  cli: 'i-lucide-square-terminal',
  recording: 'i-lucide-clapperboard',
  scan: 'i-lucide-scan-search',
}

/** What an Asset's place says, as names: a terminal's connection and window, or a connection's. */
export interface PlaceNames {
  connection: string
  window?: string
}

/** A connection and window as one label, as a place says them; none when it names neither. */
export function provenanceNames(names: { connection?: string; window?: string }): string {
  return [names.connection, names.window].filter(Boolean).join(' › ')
}

/**
 * The names to show beside a place: none when they are the place's own, as when a terminal's
 * Asset came from that terminal, so a row never says the same place twice.
 */
export function namesBeside(provenance: AssetProvenance, place?: PlaceNames): string {
  const names = provenanceNames(provenance)
  return place && names === provenanceNames(place) ? '' : names
}
