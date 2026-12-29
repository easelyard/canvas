import type { TerminalMode } from './terminal-theme.ts'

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
  /** Sessions one connection may run at once; one more is refused, nothing ends for it. */
  sessionLimit: number
  /** How long an approval prompt waits; no answer denies. */
  promptSeconds: number
  /** A takeover that takes no input for this long is released. */
  takeoverIdleMinutes: number
  /** A session idle for this long ends. */
  sessionIdleHours: number
  /** Timeline rows kept, of every session together; the oldest go first. An ended session stays
   * on the Automation page while any of its rows does. */
  logRows: number
  /** Timeline rows older than this are dropped. */
  logDays: number
}
export const defaultAutomationSettings = (): AutomationSettings => ({
  sessionLimit: 4,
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
export interface DeviceSettings {
  /** Zero disables history. The row limit applies across all devices. */
  historyHours: number
  historyRows: number
}
export interface GlobalSettings {
  contentFont: ContentFontSettings
  terminalTheme: TerminalMode
  /** Versions each Asset file keeps, its current one included; 0 keeps every version. */
  assetVersionLimit: number
  /** Where a recording stops and what a dashcam keeps. */
  recording: RecordingLimits
  cli: CliSettings
  automation: AutomationSettings
  devices: DeviceSettings
}
/** Recording caps: a normal recording stops and is saved at either; a dashcam keeps no more. */
export interface RecordingLimits {
  maxSeconds: number
  maxBytes: number
  dashcamSeconds: number
  dashcamBytes: number
}
export const defaultRecordingLimits = (): RecordingLimits => ({
  maxSeconds: 2 * 60 * 60,
  maxBytes: 200 * 1024 * 1024,
  dashcamSeconds: 30 * 60,
  dashcamBytes: 50 * 1024 * 1024,
})
/** The cap a browser offers when version limiting is switched on. */
export const DEFAULT_ASSET_VERSION_LIMIT = 10
export const defaultContentFont = (): ContentFontSettings => ({
  stack: [
    { family: 'Maple Mono NF CN' },
    { family: 'Cascadia Code PL' },
    { family: 'PingFang SC' },
    { family: 'Microsoft YaHei UI' },
    { family: 'Noto Sans CJK SC' },
    { family: 'monospace' },
  ],
  ligatures: false,
})
export const defaultSettings = (): GlobalSettings => ({
  contentFont: defaultContentFont(),
  terminalTheme: 'dark',
  assetVersionLimit: 0,
  recording: defaultRecordingLimits(),
  cli: defaultCliSettings(),
  automation: defaultAutomationSettings(),
  devices: { historyHours: 24, historyRows: 2000 },
})
