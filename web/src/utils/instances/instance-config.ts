export interface CanvasInstance {
  id: string
  name: string
  base: string
  username?: string
  builtin?: true
}
const unconfigured: CanvasInstance = { id: '', name: '', base: '' }

/** A standalone frontend has no implicit endpoint, including persisted built-in entries. */
export function instanceConfiguration(
  saved: CanvasInstance[],
  activeId: string,
  builtin?: CanvasInstance,
) {
  const instances = builtin
    ? saved.some((instance) => instance.base === builtin.base)
      ? saved
      : [builtin, ...saved]
    : saved.filter((instance) => !instance.builtin)
  return {
    instances,
    active: instances.find((instance) => instance.id === activeId) || instances[0] || unconfigured,
  }
}

/**
 * The instance a connect from the address field changes. The field shows the selected instance's
 * address, so a new address repoints that instance; an address another instance already has, the
 * read-only default instance, or no instance yet adds or selects one instead (undefined).
 */
export function repointedInstance(
  instances: readonly CanvasInstance[],
  active: CanvasInstance,
  base: string,
): CanvasInstance | undefined {
  if (!instances.length || active.builtin || active.base === base) return undefined
  return instances.some((instance) => instance.base === base) ? undefined : active
}
