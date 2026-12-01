// What a connection's terminals may do through the Canvas CLI. Enforced on the server, at the
// bridge: a CLI can claim anything, so every request is decided here before it touches a store.
import { resolveCli, type CliSettings } from '../shared/settings.ts'
import type { Source, Store } from './state.ts'

/** The connection's answers now, each it does not give taken from the global default. */
export function cliSettingsOf(store: Store, source: Source): CliSettings {
  return resolveCli(store.get<Source>('source', source.id)?.cli, store.settings().cli)
}

/** What a bridge request is for, by the setting that decides it. */
type BridgeKind = 'file' | 'directory' | 'url' | 'capture' | 'asset' | 'automation'

/**
 * Why a request is refused, naming the setting: `canvas open` of files, links and directories is
 * file preview; `canvas preview`, `capture` and `open --preview` are web preview.
 */
export function bridgeRefusal(settings: CliSettings, kind: BridgeKind): string | undefined {
  switch (kind) {
    case 'file':
    case 'directory':
    case 'url':
      return settings.filePreview ? undefined : 'cli-file-preview'
    case 'capture':
      return settings.webPreview ? undefined : 'cli-web-preview'
    case 'asset':
      return settings.assets === 'none' ? 'cli-assets' : undefined
    case 'automation':
      return settings.automation ? undefined : 'cli-automation'
  }
}

/** Whether an Asset is within reach: any with `all`; with `connection`, this one's own. */
export const assetInScope = (
  scope: CliSettings['assets'],
  source: Source,
  asset: { sourceId?: string },
) => scope === 'all' || (scope === 'connection' && asset.sourceId === source.id)
