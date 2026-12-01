export interface FontSelection {
  family: string
}
export interface ContentFontSettings {
  stack: FontSelection[]
  ligatures: boolean
}
/** Normal 12px terminal cells, measured when the shared font is selected. */
export interface TerminalCell {
  width: number
  height: number
}
export const defaultTerminalCell = (): TerminalCell => ({ width: 7.2, height: 16 })
/** What this connection's terminals may do through the Canvas CLI, each overridable per connection. */
export interface CliSettings {
  /** `canvas open` of files, links and directories. */
  filePreview: boolean
  /** `canvas preview`, `canvas capture` and `canvas open --preview`. */
  webPreview: boolean
  /** Which Assets a terminal may list, read and write; `none` includes upload. */
  assets: 'none' | 'connection' | 'all'
  /** `canvas automation`: whether a terminal may drive other terminals. */
  automation: boolean
}
export const defaultCliSettings = (): CliSettings => ({
  filePreview: true,
  webPreview: true,
  assets: 'all',
  automation: true,
})
/** How automation behaves for the whole instance. */
export interface AutomationSettings {
  /** How long an approval prompt waits; no answer denies. */
  promptSeconds: number
  /** A takeover that takes no input for this long is released. */
  takeoverIdleMinutes: number
  /** A session idle for this long ends. */
  sessionIdleHours: number
  /** Activity rows kept, and also shown; the oldest go first. */
  logRows: number
  /** Activity rows older than this are dropped. */
  logDays: number
}
export const defaultAutomationSettings = (): AutomationSettings => ({
  promptSeconds: 120,
  takeoverIdleMinutes: 10,
  sessionIdleHours: 24,
  logRows: 200,
  logDays: 7,
})
/** A connection's answers, with every field it does not name taken from the default. */
export const resolveCli = (
  override: Partial<CliSettings> | undefined,
  defaults: CliSettings,
): CliSettings => ({ ...defaults, ...override })
export interface GlobalSettings {
  contentFont: ContentFontSettings
  terminalCell: TerminalCell
  /** Versions each Asset file keeps, its current one included; 0 keeps every version. */
  assetVersionLimit: number
  cli: CliSettings
  automation: AutomationSettings
}
/** The cap a browser offers when version limiting is switched on. */
export const DEFAULT_ASSET_VERSION_LIMIT = 10
export const defaultContentFont = (): ContentFontSettings => ({
  stack: [{ family: 'Maple Mono NF CN' }, { family: 'Cascadia Code PL' }, { family: 'monospace' }],
  ligatures: false,
})
export const defaultSettings = (): GlobalSettings => ({
  contentFont: defaultContentFont(),
  terminalCell: defaultTerminalCell(),
  assetVersionLimit: 0,
  cli: defaultCliSettings(),
  automation: defaultAutomationSettings(),
})
