import type { BuildInfo } from '../../../shared/build-info.ts'
import { t } from '../plugins/i18n.ts'

declare const __CANVAS_FRONTEND_BUILD__: BuildInfo

/** This identity belongs to the loaded bundle, including an older cached page. */
export const frontendBuild = Object.freeze(__CANVAS_FRONTEND_BUILD__)

/** A server's version with its whole revision, for a tooltip. */
export const buildTitle = ({ version, revision }: BuildInfo) =>
  `${t('instances.serverVersion')}: ${[version, revision].filter(Boolean).join(' · ')}`
