/** The order in which a touch header's shortcuts take its free places; an array is one group. */
export type HeaderOrder = ReadonlyArray<string | readonly string[]>

/** A touch header's control: every one is a 44px target. */
const PLACE = 44

/**
 * The shortcuts a touch header shows beside its menu and its way out (restore, close), which always
 * keep their two places. Shortcuts take the free places in `order`, then any not named there; a
 * group takes its places together or not at all, and one that does not fit ends the row: no later
 * shortcut shows while an earlier one is in the menu.
 */
export function headerShortcuts(
  width: number,
  shortcuts: readonly string[],
  order: HeaderOrder = shortcuts,
): Set<string> {
  const free = Math.max(0, Math.floor((Number.isFinite(width) ? width : 0) / PLACE) - 2)
  const named = new Set(order.flat())
  const units = [
    ...order.map((unit) => (typeof unit === 'string' ? [unit] : [...unit])),
    ...shortcuts.filter((key) => !named.has(key)).map((key) => [key]),
  ]
    .map((unit) => unit.filter((key) => shortcuts.includes(key)))
    .filter((unit) => unit.length)
  const shown = new Set<string>()
  for (const unit of units) {
    if (shown.size + unit.length > free) break
    for (const key of unit) shown.add(key)
  }
  return shown
}
