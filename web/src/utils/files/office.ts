import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'

const maxExpandedBytes = 256 * 1024 * 1024
const maxEntries = 10_000

export const officeLimit = 50 * 1024 * 1024

// Check the declared expansion before handing the archive to the viewer. Some exporters list
// missing slide masters, which make vue-office report success with no slides. Read just the
// manifest for normal presentations and rebuild only the affected preview copy.
export function officeBytes(buffer: ArrayBuffer, extension: string) {
  if (extension === 'xls') return buffer
  const bytes = new Uint8Array(buffer)
  const manifest = '[Content_Types].xml'
  const names = new Set<string>()
  let total = 0
  const parts = unzipSync(bytes, {
    filter({ name, originalSize }) {
      names.add(name)
      total += originalSize
      if (names.size > maxEntries || total > maxExpandedBytes)
        throw new Error('Office archive too large')
      return extension === 'pptx' && name === manifest
    },
  })
  if (!parts[manifest]) return buffer
  const xml = new DOMParser().parseFromString(strFromU8(parts[manifest]), 'application/xml')
  const missing = Array.from(xml.getElementsByTagNameNS('*', 'Override')).filter((entry) => {
    const path = entry.getAttribute('PartName')?.replace(/^\//, '')
    return path?.startsWith('ppt/slideMasters/') && !names.has(path)
  })
  if (!missing.length) return buffer
  for (const entry of missing) entry.remove()
  const files = unzipSync(bytes)
  files[manifest] = strToU8(new XMLSerializer().serializeToString(xml))
  return zipSync(files, { level: 0 }).buffer
}
