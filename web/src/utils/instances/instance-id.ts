import { idDigits, idDigitsPattern, randomDigits } from '../../../../shared/ids.ts'

/**
 * A saved instance's key: `i_` and twelve Crockford digits. It names a browser's own saved
 * instance and lives outside the `cv…` record namespace; no Canvas API ever resolves it.
 */
export const instancePattern = `i_${idDigitsPattern}{${idDigits}}`
const browserInstance = new RegExp(`^${instancePattern}$`, 'i')
export const isBrowserInstance = (value: string) => browserInstance.test(value)
/** A new key, from twelve fresh random bytes. */
export const newBrowserInstance = (random: Uint8Array) => 'i_' + randomDigits(random)
