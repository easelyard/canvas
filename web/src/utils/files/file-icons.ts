// Material Icon Theme manifest and SVGs (MIT).
import {
  file,
  fileExtensions,
  fileNames,
  iconDefinitions,
} from 'material-icon-theme/dist/material-icons.json'
import folder from 'material-icon-theme/icons/folder.svg?url&no-inline'
import { fileIconResolver } from './file-icon'

const icons = '../../../../node_modules/material-icon-theme/icons/'
const urls = import.meta.glob<string>(
  [
    '../../../../node_modules/material-icon-theme/icons/*.svg',
    '!../../../../node_modules/material-icon-theme/icons/folder*.svg',
    '!../../../../node_modules/material-icon-theme/icons/*_light.*',
  ],
  { query: '?url&no-inline', import: 'default', eager: true },
)
const definitions: Record<string, { iconPath: string }> = iconDefinitions
const resolve = fileIconResolver({ file, fileExtensions, fileNames })

/** The icon for a file name; a name ending in `/` is a folder. */
export function fileIconUrl(filename: string) {
  if (filename.endsWith('/')) return folder
  const path = definitions[resolve(filename)].iconPath
  return urls[icons + path.slice(path.lastIndexOf('/') + 1)]
}
