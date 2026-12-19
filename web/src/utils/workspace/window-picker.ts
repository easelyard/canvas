import type { Connection, Runtime, RuntimeSnapshot, TerminalSnapshot } from '../../api/types.ts'
import { windowLabel } from './window-title.ts'

export interface PickerWindow extends TerminalSnapshot {
  added: boolean
}
export interface PickerSpace {
  id: string
  name: string
  terminals: PickerWindow[]
  eligible: string[]
}
/** A runtime group: a connection's runtime with the spaces its listing shows. */
interface PickerGroup {
  name: string
  runtimeId: string
  spaces: PickerSpace[]
  eligible: string[]
}

export function pickerGroups(
  connections: readonly Connection[],
  runtimes: readonly Runtime[],
  topology: readonly RuntimeSnapshot[],
  query: string,
  existing: ReadonlySet<string>,
  includeEmptyRuntimes = false,
): PickerGroup[] {
  const search = query.trim().toLocaleLowerCase()
  return connections.flatMap((connection) =>
    runtimes
      .filter((runtime) => runtime.connectionId === connection.id)
      .flatMap((runtime) => {
        const name = `${connection.name} / ${runtime.name}`
        const listing = topology.find((item) => item.id === runtime.id)
        const spaces = (listing?.spaces || []).flatMap((space) => {
          const terminals = space.terminals
            .filter((window) =>
              `${name} ${space.name} ${windowLabel(window)}`.toLocaleLowerCase().includes(search),
            )
            .map((window) => ({
              ...window,
              added: existing.has(window.id),
            }))
          return terminals.length
            ? [
                {
                  id: space.id,
                  name: space.name,
                  terminals,
                  eligible: terminals.filter((window) => !window.added).map((window) => window.id),
                },
              ]
            : []
        })
        return spaces.length || (includeEmptyRuntimes && name.toLocaleLowerCase().includes(search))
          ? [
              {
                runtimeId: runtime.id,
                name,
                spaces,
                eligible: spaces.flatMap((space) => space.eligible),
              },
            ]
          : []
      }),
  )
}
export function pickerChecked(
  keys: readonly string[],
  selected: ReadonlySet<string>,
): boolean | 'indeterminate' {
  const count = keys.filter((key) => selected.has(key)).length
  return count === 0 ? false : count === keys.length ? true : 'indeterminate'
}
export function updatePickerSelection(
  selected: readonly string[],
  keys: readonly string[],
  checked: boolean,
): string[] {
  const next = new Set(selected)
  for (const key of keys)
    if (checked) next.add(key)
    else next.delete(key)
  return [...next]
}
