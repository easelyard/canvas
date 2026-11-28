// A ZIP archive streamed as it is written: stored entries, CRC-32 and sizes after each file.
import { crc32 } from 'node:zlib'
import { Readable } from 'node:stream'

export interface ZipEntry {
  path: string
  size: number
  modified: number
  open(): Promise<Readable | undefined>
}

const LIMIT = 0xffff_fffe

function dosTime(ms: number) {
  const date = new Date(ms)
  const year = Math.max(1980, date.getFullYear())
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
  }
}

/**
 * The archive's exact length: each entry's local header, name, bytes and data descriptor, its
 * central directory record, then the end record. Known before any byte is written.
 */
export const zipSize = (entries: readonly Pick<ZipEntry, 'path' | 'size'>[]) =>
  entries.reduce(
    (total, entry) => total + entry.size + 30 + 16 + 46 + 2 * Buffer.byteLength(entry.path),
    22,
  )

/** Entries are stored, not compressed: Asset files are usually compressed media already. */
export function zipStream(entries: ZipEntry[]): Readable {
  if (zipSize(entries) > LIMIT)
    throw new Error('This Asset is too large to download as one archive')
  return Readable.from(
    (async function* () {
      const central: Buffer[] = []
      let offset = 0
      for (const entry of entries) {
        const name = Buffer.from(entry.path),
          { time, date } = dosTime(entry.modified)
        const local = Buffer.alloc(30)
        local.writeUInt32LE(0x04034b50, 0)
        local.writeUInt16LE(20, 4)
        // Bit 3: sizes and CRC follow the data; bit 11: the name is UTF-8.
        local.writeUInt16LE(0x0808, 6)
        local.writeUInt16LE(0, 8)
        local.writeUInt16LE(time, 10)
        local.writeUInt16LE(date, 12)
        local.writeUInt16LE(name.length, 26)
        yield local
        yield name
        let crc = 0,
          size = 0
        const body = await entry.open()
        if (!body) throw new Error(`File missing from storage: ${entry.path}`)
        for await (const chunk of body as AsyncIterable<Buffer>) {
          crc = crc32(chunk, crc)
          size += chunk.length
          yield chunk
        }
        if (size !== entry.size) throw new Error(`File changed in storage: ${entry.path}`)
        const descriptor = Buffer.alloc(16)
        descriptor.writeUInt32LE(0x08074b50, 0)
        descriptor.writeUInt32LE(crc >>> 0, 4)
        descriptor.writeUInt32LE(size, 8)
        descriptor.writeUInt32LE(size, 12)
        yield descriptor
        const header = Buffer.alloc(46)
        header.writeUInt32LE(0x02014b50, 0)
        header.writeUInt16LE(20, 4)
        header.writeUInt16LE(20, 6)
        header.writeUInt16LE(0x0808, 8)
        header.writeUInt16LE(time, 12)
        header.writeUInt16LE(date, 14)
        header.writeUInt32LE(crc >>> 0, 16)
        header.writeUInt32LE(size, 20)
        header.writeUInt32LE(size, 24)
        header.writeUInt16LE(name.length, 28)
        header.writeUInt32LE(offset, 42)
        central.push(header, name)
        offset += local.length + name.length + size + descriptor.length
      }
      const directory = Buffer.concat(central)
      const end = Buffer.alloc(22)
      end.writeUInt32LE(0x06054b50, 0)
      end.writeUInt16LE(entries.length, 8)
      end.writeUInt16LE(entries.length, 10)
      end.writeUInt32LE(directory.length, 12)
      end.writeUInt32LE(offset, 16)
      yield directory
      yield end
    })(),
  )
}
