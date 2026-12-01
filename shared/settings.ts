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
export interface GlobalSettings {
  contentFont: ContentFontSettings
  terminalCell: TerminalCell
  /** Versions each Asset file keeps, its current one included; 0 keeps every version. */
  assetVersionLimit: number
  /** Where a recording stops and what a dashcam keeps. */
  recording: RecordingLimits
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
  stack: [{ family: 'Maple Mono NF CN' }, { family: 'Cascadia Code PL' }, { family: 'monospace' }],
  ligatures: false,
})
export const defaultSettings = (): GlobalSettings => ({
  contentFont: defaultContentFont(),
  terminalCell: defaultTerminalCell(),
  assetVersionLimit: 0,
  recording: defaultRecordingLimits(),
})
