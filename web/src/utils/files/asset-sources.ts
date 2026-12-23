// A browser selection or drop as the files of one Asset: folders become trees, and a selection
// that cannot be read whole is refused.
import { t } from '../../plugins/i18n.ts'
import { readFileTransfer } from '../browser-file-input.ts'

/** One file of a selection, at the path it takes inside an Asset. */
export interface AssetSource {
  path: string
  file: File
}

const MAX_FILES = 4096
const unreadable = () => new Error(t('assets.unreadable'))

/** Every entry a directory holds; readEntries returns a batch at a time. */
function readDirectory(directory: FileSystemDirectoryEntry): Promise<FileSystemEntry[]> {
  const reader = directory.createReader(),
    entries: FileSystemEntry[] = []
  return new Promise((resolve, reject) => {
    const next = () =>
      reader.readEntries(
        (batch) => {
          if (!batch.length) return resolve(entries)
          entries.push(...batch)
          next()
        },
        () => reject(unreadable()),
      )
    next()
  })
}

const entryFile = (entry: FileSystemFileEntry) =>
  new Promise<File>((resolve, reject) => entry.file(resolve, () => reject(unreadable())))

/**
 * Dropped or chosen files, with folders as trees named from their own name. Empty folders are left
 * out; a selection that cannot be read whole is refused, never uploaded in part.
 */
export async function readAssetSources(
  data: DataTransfer | FileList | File[],
): Promise<AssetSource[]> {
  const sources: AssetSource[] = []
  const add = (path: string, file: File) => {
    if (sources.length >= MAX_FILES) throw new Error(t('assets.tooMany'))
    sources.push({ path, file })
  }
  const visit = async (entry: FileSystemEntry, path: string) => {
    if (entry.isFile) add(path, await entryFile(entry as FileSystemFileEntry))
    else if (entry.isDirectory)
      for (const child of (await readDirectory(entry as FileSystemDirectoryEntry)).sort((a, b) =>
        a.name.localeCompare(b.name),
      ))
        await visit(child, `${path}/${child.name}`)
  }
  // A transfer by its shape: one from another frame is not this window's DataTransfer.
  if ('items' in data) {
    // Entries must be taken while the drop event is current.
    const entries = [...data.items]
      .filter((item) => item.kind === 'file')
      .map((item) => item.webkitGetAsEntry?.())
    if (entries.length && entries.every(Boolean)) {
      for (const entry of entries) await visit(entry!, entry!.name)
      return sources
    }
    // Without filesystem entries the transfer is read whole: its files, or each item's file.
    const { files, error } = readFileTransfer(data)
    if (error) throw unreadable()
    for (const file of files) add(file.name, file)
    return sources
  }
  // A chosen folder names each file by its relative path.
  for (const file of data) add(file.webkitRelativePath || file.name, file)
  return sources
}
