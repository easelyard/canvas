/** The same terminal can be shown on any number of canvases and move between spaces. */
export const terminalIdentityKey = (instance: string, terminalId: string) =>
  `${instance}:${terminalId}`
const prefixes = ['canvas:terminal-settings:', 'canvas:window-canvas:', 'canvas:capture-view:']
/** Prune only from an instance's complete terminal directory, including offline terminals. */
export function pruneTerminalPreferences(
  instance: string,
  ids: ReadonlySet<string>,
  storage?: Storage,
) {
  try {
    storage ||= localStorage
    const roots = prefixes.map((prefix) => prefix + instance + ':')
    for (let i = storage.length - 1; i >= 0; i--) {
      const key = storage.key(i)
      const root = roots.find((r) => key?.startsWith(r))
      if (key && root && !ids.has(key.slice(root.length))) storage.removeItem(key)
    }
  } catch {
    /* Storage may be unavailable. */
  }
}
