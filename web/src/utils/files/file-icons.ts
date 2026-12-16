// Material Icon Theme manifest and SVGs (MIT).
import {
  file,
  fileExtensions,
  fileNames,
  iconDefinitions,
} from 'material-icon-theme/dist/material-icons.json'
import folder from 'material-icon-theme/icons/folder.svg?url&no-inline'
import folderOpen from 'material-icon-theme/icons/folder-open.svg?url&no-inline'
import { fileIconAliases, fileIconResolver } from './file-icon.ts'

const icons = '../../../../node_modules/material-icon-theme/icons/'
const urls = import.meta.glob<string>(
  [
    '../../../../node_modules/material-icon-theme/icons/*.svg',
    '!../../../../node_modules/material-icon-theme/icons/folder*.svg',
  ],
  { query: '?url&no-inline', import: 'default', eager: true },
)
const definitions: Record<string, { iconPath: string }> = iconDefinitions
const resolve = fileIconResolver({ file, fileExtensions, fileNames, aliases: fileIconAliases })

/** The icon for a file name; a name ending in `/` is a folder, shown open or closed. */
export function fileIconUrls(filename: string, open = false) {
  if (filename.endsWith('/')) return { dark: open ? folderOpen : folder }
  const path = definitions[resolve(filename)].iconPath
  const svg = icons + path.slice(path.lastIndexOf('/') + 1)
  return { dark: urls[svg], light: urls[svg.replace(/\.svg$/, '_light.svg')] }
}
