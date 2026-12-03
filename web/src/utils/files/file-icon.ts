export type FileIconManifest = {
  file: string
  fileNames: Record<string, string>
  fileExtensions: Record<string, string>
}

/**
 * Extensions that have no icon of their own in the manifest, and the one they show instead.
 * A terminal recording (asciicast) is the one file Canvas both reads itself and shows as a
 * player, so it takes the console's icon rather than the blank default.
 */
export const fileIconAliases: Record<string, string> = { cast: 'console' }

/** Match Material Icon Theme file associations case-insensitively: exact name, then the longest extension, then the default icon. */
export function fileIconResolver({
  file,
  fileNames,
  fileExtensions,
  aliases,
}: FileIconManifest & { aliases?: Record<string, string> }) {
  const lower = (map: Record<string, string>) =>
    new Map(Object.entries(map).map(([key, icon]) => [key.toLowerCase(), icon]))
  const names = lower(fileNames),
    extensions = lower(fileExtensions)
  return (filename: string) => {
    const name = filename.slice(filename.lastIndexOf('/') + 1).toLowerCase()
    const icon = names.get(name)
    if (icon) return icon
    for (let dot = name.indexOf('.'); dot >= 0; dot = name.indexOf('.', dot + 1)) {
      const extension = name.slice(dot + 1)
      const icon = extensions.get(extension)
      if (icon) return icon
      const alias = aliases?.[extension]
      if (alias) return alias
    }
    return file
  }
}
