// Deploying this CLI on a machine: one payload per content hash, and the `canvas` launcher.
import { createHash, randomBytes } from 'node:crypto'
import { constants } from 'node:fs'
import { link, lstat, mkdir, open, readdir, readFile, rename, rm, utimes } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { bridgeRegistry, listening } from '../terminal.ts'
import { Refusal } from './refusal.ts'

/** The first lines of a launcher Canvas wrote; any other `canvas` is left alone. */
export const LAUNCHER_MARKER = '#!/bin/sh\n# @easelyard/canvas managed launcher\n'
/** The Python helper Canvas used to install as `canvas`; it is Canvas's own, so it is replaced. */
const HELPER_MARKER = '#!/usr/bin/env python3\n# @easelyard/canvas managed helper\n'
/** The same launcher and helper written under the package's previous name: Canvas's own, replaced
 * once by the first launch of the renamed package. */
const LEGACY_LAUNCHER_MARKER = '#!/bin/sh\n# @thezzisu/canvas managed launcher\n'
const LEGACY_HELPER_MARKER = '#!/usr/bin/env python3\n# @thezzisu/canvas managed helper\n'

/** Whether a `canvas` file is one Canvas wrote, under this name or the previous one. */
const ours = (text: string) =>
  text.startsWith(LAUNCHER_MARKER) ||
  text.startsWith(HELPER_MARKER) ||
  text.startsWith(LEGACY_LAUNCHER_MARKER) ||
  text.startsWith(LEGACY_HELPER_MARKER)
/** Payloads no bridge names and untouched this long are removed when a connection is made. */
const STALE_MS = 24 * 60 * 60_000

export const payloadRoot = () => join(homedir(), '.local/share/canvas/cli')

const owner = () => process.getuid?.()
const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`

/** A directory owned by this account that nobody else can write. */
async function safeDirectory(path: string, mode = 0o700) {
  await mkdir(path, { recursive: true, mode })
  const info = await lstat(path)
  if (!info.isDirectory() || info.uid !== owner() || info.mode & 0o002)
    throw new Refusal('Canvas CLI path is unsafe; leaving it untouched')
}

/** Points `~/.local/bin/canvas` at this payload, unless that name belongs to something else. */
async function writeLauncher(node: string, payload: string) {
  const home = homedir()
  const info = await lstat(home)
  if (info.uid !== owner() || info.mode & 0o002)
    throw new Refusal('Canvas CLI path is unsafe; leaving it untouched')
  const bin = join(home, '.local/bin')
  await safeDirectory(join(home, '.local'), 0o755)
  await safeDirectory(bin, 0o755)
  const target = join(bin, 'canvas')
  const body = `${LAUNCHER_MARKER}exec ${quote(node)} ${quote(payload)} "$@"\n`
  const existing = await lstat(target).catch(() => undefined)
  if (existing) {
    if (!existing.isFile() || existing.uid !== owner() || existing.size > 64 * 1024) return
    const current = await readFile(target, 'utf8')
    if (current === body || !ours(current)) return
  }
  const temporary = join(bin, `.canvas.${randomBytes(16).toString('hex')}.tmp`)
  const file = await open(
    temporary,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o755,
  )
  try {
    await file.writeFile(body)
    await file.chmod(0o755)
    await file.sync()
    await file.close()
    if (!existing) await link(temporary, target).catch(() => {})
    else {
      // Replace only the launcher read above, never one written meanwhile.
      const now = await lstat(target).catch(() => undefined)
      if (
        now?.isFile() &&
        now.ino === existing.ino &&
        now.size === existing.size &&
        now.mtimeMs === existing.mtimeMs
      )
        await rename(temporary, target)
    }
  } finally {
    await file.close().catch(() => {})
    await rm(temporary, { force: true })
  }
}

/** Payloads named by a live bridge, so another Canvas server's CLI is never removed. */
async function referencedPayloads() {
  const referenced = new Set<string>()
  const directory = bridgeRegistry()
  for (const name of await readdir(directory).catch(() => [] as string[])) {
    if (!name.endsWith('.json')) continue
    try {
      const record = JSON.parse(await readFile(join(directory, name), 'utf8')) as {
        socket?: unknown
        payload?: unknown
      }
      if (
        typeof record.payload === 'string' &&
        typeof record.socket === 'string' &&
        (await listening(record.socket))
      )
        referenced.add(dirname(record.payload))
    } catch {
      /* Not a record this CLI can use. */
    }
  }
  return referenced
}

async function pruneStale(keep: string) {
  const root = payloadRoot(),
    referenced = await referencedPayloads()
  for (const name of await readdir(root).catch(() => [] as string[])) {
    const path = join(root, name)
    if (path === keep || referenced.has(path)) continue
    const info = await lstat(path).catch(() => undefined)
    if (info?.isDirectory() && Date.now() - info.mtimeMs > STALE_MS)
      await rm(path, { recursive: true, force: true })
  }
}

/**
 * This payload serves a new connection: the launcher names it, and stale payloads go. Prints the
 * Node.js and payload paths the server records in its bridges.
 */
export async function ready(node: string | undefined, payload: string) {
  if (!node?.startsWith('/')) throw new Refusal('Invalid Node.js path')
  const directory = dirname(payload)
  const now = new Date()
  await utimes(directory, now, now).catch(() => {})
  // The launcher is a convenience: a home it cannot safely write to leaves `canvas` unchanged,
  // while the bridge still names this payload for every `canvas` that hands off to it.
  const launcher = await writeLauncher(node, payload).then(
    () => true,
    (error: unknown) => {
      if (error instanceof Refusal) return false
      throw error
    },
  )
  if (dirname(directory) === payloadRoot()) await pruneStale(directory)
  return { node, payload, launcher }
}

/**
 * Moves a payload the server just streamed into its content-addressed place. Its bytes must hash
 * to `hash`; a payload already there wins, since it holds the same bytes.
 */
export async function install(
  hash: string | undefined,
  node: string | undefined,
  incoming: string,
) {
  const root = payloadRoot(),
    from = dirname(incoming)
  // Only an upload the bootstrap made is this step's to move or remove.
  if (dirname(from) !== root || !basename(from).startsWith('.incoming.'))
    throw new Refusal('Canvas CLI path is unsafe; leaving it untouched')
  try {
    if (!hash || !/^[a-f0-9]{64}$/u.test(hash)) throw new Refusal('Invalid Canvas CLI hash')
    const bytes = await readFile(incoming)
    if (createHash('sha256').update(bytes).digest('hex') !== hash)
      throw new Refusal('Canvas CLI checksum mismatch')
    await safeDirectory(root)
    const to = join(root, hash),
      payload = join(to, 'canvas.mjs')
    try {
      await rename(from, to)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== 'EEXIST' && code !== 'ENOTEMPTY') throw error
      // A payload already there wins, as it holds the same bytes; a damaged one is replaced.
      const present = await readFile(payload).catch(() => undefined)
      if (!present || createHash('sha256').update(present).digest('hex') !== hash) {
        await rm(to, { recursive: true, force: true })
        await rename(from, to)
      }
    }
    return await ready(node, payload)
  } finally {
    await rm(from, { recursive: true, force: true })
  }
}
