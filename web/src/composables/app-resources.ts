import {
  DEFAULT_PRELOAD_FONT,
  isBundledFontWarm,
  preloadBundledFont,
} from '../utils/settings/fonts.ts'
import { createResourceBootstrapper, type StartupResource } from '../utils/resource-bootstrap.ts'
import { t } from '../plugins/i18n.ts'

const startupResources: readonly StartupResource[] = [
  {
    id: 'font:maple',
    totalCount: DEFAULT_PRELOAD_FONT.faces.length,
    totalBytes: DEFAULT_PRELOAD_FONT.faces.reduce((sum, face) => sum + face.bytes, 0),
    isWarm: () => isBundledFontWarm(DEFAULT_PRELOAD_FONT.family),
    load: (onProgress) => preloadBundledFont(DEFAULT_PRELOAD_FONT.family, onProgress),
  },
]

export const appResources = createResourceBootstrapper(startupResources, () =>
  t('common.resourceLoadFailed'),
)
