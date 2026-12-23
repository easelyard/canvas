// What a connection's terminals may do through the Canvas CLI. Enforced on the server, at the
// A CLI can claim anything, so every request is decided here before it touches a store.
import { resolveCli, type CliSettings } from '../shared/settings.ts'
import type { Connection } from './model.ts'
import type { Store } from './state.ts'

/** The connection's answers now, each it does not give taken from the global default. */
export function cliSettingsOf(store: Store, connection: Connection): CliSettings {
  return resolveCli(store.get<Connection>('connection', connection.id)?.cli, store.settings().cli)
}

/** What a CLI request is for, by the setting that decides it. */
type CliRequestKind = 'file' | 'directory' | 'url' | 'capture' | 'asset' | 'automation'

/**
 * Why a request is refused, naming the setting: `canvas open` of files, links and directories is
 * file preview; `canvas preview`, `capture` and `open --preview` are web preview.
 */
export function cliRefusal(settings: CliSettings, kind: CliRequestKind): string | undefined {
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
  connection: Connection,
  asset: { runtimeId?: string },
  store: Store,
) =>
  scope === 'all' ||
  (scope === 'connection' &&
    asset.runtimeId !== undefined &&
    store.resolveRuntime(asset.runtimeId)?.connection.id === connection.id)
