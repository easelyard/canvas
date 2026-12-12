import type { Plugin } from 'vite'
import { contentFontCss } from '../web/src/utils/settings/font-catalog.ts'

/** Let Vite resolve, hash and publish font URLs just like other imported assets. */
export function contentFontsPlugin(): Plugin {
  const id = 'virtual:canvas-fonts.css'
  return {
    name: 'canvas-fonts',
    resolveId(connection) {
      if (connection === id) return `\0${id}`
    },
    load(connection) {
      if (connection === `\0${id}`) return contentFontCss((file) => `/src/assets/fonts/${file}`)
    },
  }
}
