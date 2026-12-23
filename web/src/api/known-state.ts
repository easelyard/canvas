import type { StateVersion } from '../../../shared/state-version.ts'

let newest: StateVersion | undefined

/**
 * Remember the newest shared state this page has heard of, from a snapshot or from the answer to a
 * write; false when it already knew of a newer one. A snapshot made before a write can arrive after
 * the write's answer, and would take back text the user was told is stored.
 */
export function learnState({ instanceId, revision }: StateVersion): boolean {
  if (newest?.instanceId === instanceId && revision < newest.revision) return false
  newest = { instanceId, revision }
  return true
}
