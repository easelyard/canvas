import type { Connection, Runtime, RuntimeResource, WindowResource } from '../../api/types.ts'
import { windowLabel } from './window-title.ts'

export interface PickerWindow extends WindowResource {
  key: string
  added: boolean
  runtimeId: string
}
export interface PickerSpace {
  id: string
  name: string
  windows: PickerWindow[]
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
  resources: readonly RuntimeResource[],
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
        const resource = resources.find((item) => item.id === runtime.id)
        const spaces = (resource?.spaces || []).flatMap((space) => {
          const windows = space.windows
            .filter((window) =>
              `${name} ${space.name} ${windowLabel(window)}`.toLocaleLowerCase().includes(search),
            )
            .map((window) => ({
              ...window,
              key: `${runtime.id}/${space.id}/${window.id}`,
              runtimeId: runtime.id,
              added: existing.has(`${runtime.id}/${window.id}`),
            }))
          return windows.length
            ? [
                {
                  id: space.id,
                  name: space.name,
                  windows,
                  eligible: windows.filter((window) => !window.added).map((window) => window.key),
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
/** The one value a single choice emits for a window: its runtime and window, never its space. */
export const pickerWindowChoice = (runtimeId: string, windowId: string) =>
  `${runtimeId}/${windowId}`

/** What a single choice value says: the runtime chosen, or one of its windows. */
export function pickerChoice(value: string): { runtimeId: string; windowId?: string } | undefined {
  const [runtimeId, windowId] = value.split('/')
  if (!runtimeId) return
  return { runtimeId, ...(windowId ? { windowId } : {}) }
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
