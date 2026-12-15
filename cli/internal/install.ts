// Deploying this CLI on a machine: one payload per content hash, and the `canvas` launcher.
import { hash as digest, randomBytes } from 'node:crypto'
import { constants, type Stats } from 'node:fs'
import { link, lstat, mkdir, open, readdir, readFile, rename, rm, utimes } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative } from 'node:path'
import { Refusal } from './refusal.ts'

/** The first lines of a launcher Canvas wrote; any other `canvas` is left alone. */
export const LAUNCHER_MARKER = '#!/bin/sh\n# @easelyard/canvas managed launcher\n'
const CMD_MARKER = '@echo off\r\nrem @easelyard/canvas managed launcher\r\n'
/** The Python helper Canvas used to install as `canvas`; it is Canvas's own, so it is replaced. */
const HELPER_MARKER = '#!/usr/bin/env python3\n# @easelyard/canvas managed helper\n'
/** The same launcher and helper written under the package's previous name: Canvas's own, replaced
 * once by the first launch of the renamed package. */
const LEGACY_LAUNCHER_MARKER = '#!/bin/sh\n# @thezzisu/canvas managed launcher\n'
const LEGACY_HELPER_MARKER = '#!/usr/bin/env python3\n# @thezzisu/canvas managed helper\n'

/** Whether a `canvas` file is one Canvas wrote, under this name or the previous one. */
const ours = (text: string) =>
  text.startsWith(LAUNCHER_MARKER) ||
  text.startsWith(CMD_MARKER) ||
  text.startsWith(HELPER_MARKER) ||
  text.startsWith(LEGACY_LAUNCHER_MARKER) ||
  text.startsWith(LEGACY_HELPER_MARKER)
/** Payloads no bridge names and untouched this long are removed when a connection is made. */
const STALE_MS = 24 * 60 * 60_000

export const payloadRoot = () => join(homedir(), '.local/share/canvas/cli')

const windows = process.platform === 'win32'
export const launcherPath = () => join(homedir(), '.local/bin', windows ? 'canvas.cmd' : 'canvas')
// Windows protects the user profile with ACLs, not POSIX ownership and mode bits.
const owned = (info: Stats) => windows || info.uid === process.getuid?.()
const safe = (info: Stats) => owned(info) && (windows || !(info.mode & 0o002))
const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`

/** A directory owned by this account that nobody else can write. */
async function safeDirectory(path: string, mode = 0o700) {
  await mkdir(path, { recursive: true, mode })
  const info = await lstat(path)
  if (!info.isDirectory() || !safe(info))
    throw new Refusal('Canvas CLI path is unsafe; leaving it untouched')
}

/** Points `~/.local/bin/canvas` at this payload, unless that name belongs to something else. */
async function writeLauncher(node: string, payload: string) {
  const home = homedir()
  if (!safe(await lstat(home))) throw new Refusal('Canvas CLI path is unsafe; leaving it untouched')
  const target = launcherPath()
  const bin = dirname(target)
  await safeDirectory(join(home, '.local'), 0o755)
  await safeDirectory(bin, 0o755)
  // Keep the Windows launcher ASCII even when the user profile has a non-ASCII name.
  const body = windows
    ? `${CMD_MARKER}setlocal DisableDelayedExpansion\r\nnode.exe "%~dp0${relative(bin, payload).replaceAll('%', '%%')}" %*\r\n`
    : `${LAUNCHER_MARKER}exec ${quote(node)} ${quote(payload)} "$@"\n`
  const existing = await lstat(target).catch(() => undefined)
  if (existing) {
    if (!existing.isFile() || !owned(existing) || existing.size > 64 * 1024) return false
    const current = await readFile(target, 'utf8')
    if (current === body) return true
    if (!ours(current)) return false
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
    if (!existing) await link(temporary, target)
    else {
      // Replace only the launcher read above, never one written meanwhile.
      const now = await lstat(target).catch(() => undefined)
      if (
        !now?.isFile() ||
        now.ino !== existing.ino ||
        now.size !== existing.size ||
        now.mtimeMs !== existing.mtimeMs
      )
        return false
      await rename(temporary, target)
    }
    return true
  } finally {
    await file.close().catch(() => {})
    await rm(temporary, { force: true })
  }
}

async function pruneStale(keep: string) {
  const root = payloadRoot()
  for (const name of await readdir(root).catch(() => [] as string[])) {
    const path = join(root, name)
    if (path === keep) continue
    const info = await lstat(path).catch(() => undefined)
    // An interrupted install's `.incoming.*` copy is stale on the same clock as a payload.
    if (info?.isDirectory() && Date.now() - info.mtimeMs > STALE_MS)
      await rm(path, { recursive: true, force: true })
  }
}

/**
 * This payload serves a new connection: the launcher names it, and stale payloads go. Prints the
 * Node.js and payload paths the server records in its bridges.
 */
export async function ready(node: string | undefined, payload: string) {
  if (!node || !isAbsolute(node)) throw new Refusal('Invalid Node.js path')
  const directory = dirname(payload)
  const now = new Date()
  await utimes(directory, now, now).catch(() => {})
  // The launcher is a convenience: a home it cannot write leaves `canvas` unchanged, while the
  // payload still serves every command the machine runs.
  const launcher = await writeLauncher(node, payload).catch(() => false)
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
  return ready(node, await storePayload(hash, incoming))
}

/** Stage verified bytes without changing the current machine's launcher. */
export async function storePayload(hash: string | undefined, incoming: string) {
  const root = payloadRoot(),
    from = dirname(incoming)
  // Only an upload the bootstrap made is this step's to move or remove.
  if (dirname(from) !== root || !basename(from).startsWith('.incoming.'))
    throw new Refusal('Canvas CLI path is unsafe; leaving it untouched')
  try {
    if (!hash || !/^[a-f0-9]{64}$/u.test(hash)) throw new Refusal('Invalid Canvas CLI hash')
    const bytes = await readFile(incoming)
    if (digest('sha256', bytes) !== hash) throw new Refusal('Canvas CLI checksum mismatch')
    await safeDirectory(root)
    const to = join(root, hash),
      payload = join(to, 'canvas.mjs')
    try {
      await rename(from, to)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== 'EEXIST' && code !== 'ENOTEMPTY' && !(windows && code === 'EPERM')) throw error
      // A payload already there wins, as it holds the same bytes; a damaged one is replaced.
      const present = await readFile(payload).catch(() => undefined)
      if (!present || digest('sha256', present) !== hash) {
        await rm(to, { recursive: true, force: true })
        await rename(from, to)
      }
    }
    return payload
  } finally {
    await rm(from, { recursive: true, force: true })
  }
}
