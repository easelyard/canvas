// Sockets Canvas owns on this machine: reverse-forwarded endpoints and the bridge registry.
import { createHash, randomBytes } from 'node:crypto'
import { constants } from 'node:fs'
import { link, lstat, open, readFile, unlink } from 'node:fs/promises'
import { createConnection } from 'node:net'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { privateDirectory } from './inbox.ts'
import { Refusal } from './refusal.ts'

const owner = () => process.getuid?.()

/** Whether anything still listens on a Unix socket path. */
function listened(path: string) {
  return new Promise<boolean>((resolve, reject) => {
    const socket = createConnection(path)
    const done = (value: boolean) => {
      socket.destroy()
      resolve(value)
    }
    socket.setTimeout(200, () => done(true))
    socket.once('connect', () => done(true))
    socket.once('error', (error: NodeJS.ErrnoException) =>
      error.code === 'ECONNREFUSED' || error.code === 'ENOENT' ? done(false) : reject(error),
    )
  })
}

/**
 * OpenSSH leaves reverse Unix socket names behind when its channel exits. `ready` names each
 * socket's inode; `clean` removes only an inode seen before, in a private directory, once nothing
 * listens on it. Another listener is never replaced.
 */
export async function reverseSockets(operation: string | undefined, argument: string | undefined) {
  let entries: Record<string, string | null>
  try {
    entries = JSON.parse(argument || '')
  } catch {
    throw new Refusal('Invalid reverse socket request')
  }
  const result: Record<string, string> = {}
  for (const [path, expected] of Object.entries(entries)) {
    const parent = await lstat(dirname(path))
    if (!parent.isDirectory() || parent.uid !== owner() || parent.mode & 0o077)
      throw new Refusal('Reverse socket directory is not private')
    let info
    try {
      info = await lstat(path)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      if (operation === 'ready') throw new Refusal('Reverse socket is not ready')
      continue
    }
    if (!info.isSocket() || info.uid !== owner())
      throw new Refusal('Reverse socket path is not owned by Canvas')
    const identity = `${info.dev}:${info.ino}`
    if (operation === 'ready') {
      result[path] = identity
      continue
    }
    if (expected !== identity)
      throw new Refusal('Reverse socket was replaced; leaving it untouched')
    if (await listened(path)) throw new Refusal('Previous reverse socket listener is still active')
    const current = await lstat(path).catch(() => undefined)
    if (!current) continue
    if (current.dev !== info.dev || current.ino !== info.ino)
      throw new Refusal('Reverse socket changed during cleanup')
    await unlink(path)
  }
  return result
}

/** Registers or removes this server's bridge record; a different record is never replaced. */
export async function bridgeRecord(operation: string | undefined, body: string) {
  const record = JSON.parse(body) as { nativeSocket: string; secret: string }
  const base = join(homedir(), '.local/state/canvas/bridges')
  await privateDirectory(base, 'Canvas bridge registry directory is not private')
  const key = createHash('sha256')
    .update(record.nativeSocket + '\0' + record.secret)
    .digest('hex')
  const target = join(base, key + '.json')
  const expected = JSON.stringify(record) + '\n'
  const existing = await lstat(target).catch(() => undefined)
  const same = async () => existing!.isFile() && (await readFile(target, 'utf8')) === expected
  if (operation === 'remove') {
    if (existing) {
      if (!(await same())) throw new Refusal('Canvas bridge registry changed; leaving it untouched')
      await unlink(target)
    }
    return target
  }
  if (existing) {
    if (await same()) return target
    throw new Refusal('Canvas bridge registry key collision')
  }
  const temporary = join(base, `.${key}.${randomBytes(8).toString('hex')}.tmp`)
  const file = await open(
    temporary,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL,
    0o600,
  )
  try {
    await file.writeFile(expected)
    await file.sync()
    await file.close()
    await link(temporary, target)
  } finally {
    await file.close().catch(() => {})
    await unlink(temporary).catch(() => {})
  }
  const directory = await open(base, constants.O_RDONLY | constants.O_DIRECTORY)
  try {
    await directory.sync()
  } finally {
    await directory.close()
  }
  return target
}
