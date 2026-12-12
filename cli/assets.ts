// `canvas assets`: keep files from this terminal in Canvas, and take them back.
import { randomBytes } from 'node:crypto'
import { constants, createWriteStream } from 'node:fs'
import { link, lstat, mkdir, open, readdir, realpath, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { Socket } from 'node:net'
import { formatBytes } from './open.ts'
import {
  CanvasError,
  connectBridge,
  Lines,
  routingError,
  send,
  machineBridge,
  settingRefusal,
  UsageError,
  writable,
  type Runtime,
  type TerminalIdentity,
} from './terminal.ts'

const MAX_FILES = 4096
const messages = {
  timeout: 'Canvas did not answer in time',
  closed: 'Canvas connection closed',
  invalid: 'invalid Canvas response',
  tooLarge: 'Canvas response is too large',
}
const reasons: Record<string, string> = {
  'asset-not-found': 'no such Asset',
  'asset-path-not-found': 'that path is not in this Asset',
  'asset-version-not-found': 'that version is not kept',
  'asset-invalid': 'invalid Asset request; update the Canvas CLI and server together',
  'asset-unavailable': 'Assets are not enabled on this Canvas server',
  'connection-changed': 'the Canvas connection changed; reconnect this terminal and retry',
  'asset-failed': 'Canvas could not complete this request',
}

function rejection(identity: TerminalIdentity, reply: Record<string, unknown>): CanvasError {
  const refused = settingRefusal(reply)
  if (refused) return refused
  if (reply.reason === 'asset-conflict' && Array.isArray(reply.paths))
    return new CanvasError(
      `already in this Asset: ${reply.paths.map((path) => JSON.stringify(path)).join(', ')}; use --replace to keep them as new versions`,
    )
  if (reply.reason === 'pane-unavailable')
    return routingError(identity, 'herdr pane is unavailable')
  return new CanvasError(
    (typeof reply.reason === 'string' && reasons[reply.reason]) || 'Canvas rejected this request',
  )
}

interface Exchange {
  identity: TerminalIdentity
  socket: Socket
  lines: Lines
}

async function exchange<T>(
  runtime: Runtime | undefined,
  request: Record<string, unknown>,
  work: (exchange: Exchange) => Promise<T>,
): Promise<T> {
  // Assets need no pane: outside one, they belong to the connection alone.
  const { identity, bridge } = await machineBridge(runtime)
  if (!bridge)
    throw routingError(
      identity,
      identity.pane
        ? 'no Canvas bridge for this herdr socket'
        : 'no Canvas connection serves this machine',
    )
  const socket = await connectBridge(bridge)
  try {
    const lines = new Lines(socket, 64 * 1024 * 1024)
    await send(
      socket,
      {
        version: 1,
        secret: bridge.secret,
        nativeSocket: identity.nativeSocket,
        paneId: identity.pane,
        kind: 'asset',
        ...request,
      },
      4 * 1024 * 1024,
    )
    return await work({ identity, socket, lines })
  } finally {
    socket.destroy()
  }
}

async function answer(exchange: Exchange, timeoutMs = 60_000) {
  const reply = await exchange.lines.next(timeoutMs, messages)
  if (reply.ok !== true) throw rejection(exchange.identity, reply)
  return reply
}

interface LocalFile {
  /** Where it lands in the Asset. */
  path: string
  /** Where it is on this machine. */
  connection: string
  size: number
}

/** Files under the arguments, named from each argument's own name; links are not followed. */
export async function collect(arguments_: string[]): Promise<LocalFile[]> {
  const files: LocalFile[] = []
  const visit = async (connection: string, path: string) => {
    const info = await lstat(connection)
    if (info.isSymbolicLink()) return
    if (info.isDirectory()) {
      for (const name of (await readdir(connection)).sort())
        await visit(join(connection, name), `${path}/${name}`)
      return
    }
    if (!info.isFile()) return
    if (files.length >= MAX_FILES)
      throw new CanvasError(`an Asset holds at most ${MAX_FILES} files`)
    files.push({ path, connection, size: info.size })
  }
  for (const argument of arguments_) {
    let target: string
    try {
      target = await realpath(argument)
    } catch {
      throw new CanvasError(`cannot read ${JSON.stringify(argument)}`)
    }
    const info = await lstat(target)
    if (!info.isFile() && !info.isDirectory())
      throw new CanvasError(`${JSON.stringify(argument)} is not a file or directory`)
    const before = files.length
    await visit(target, basename(target))
    if (files.length === before && info.isDirectory())
      throw new CanvasError(`${JSON.stringify(argument)} holds no files`)
  }
  const seen = new Set<string>(),
    repeated = new Set<string>()
  for (const file of files) (seen.has(file.path) ? repeated : seen).add(file.path)
  if (repeated.size)
    throw new CanvasError(
      `two files would share a name: ${[...repeated].map((path) => JSON.stringify(path)).join(', ')}`,
    )
  return files
}

export async function push(
  paths: string[],
  options: {
    to?: string
    name?: string
    description?: string
    replace?: boolean
    runtime?: Runtime
  },
) {
  if (!paths.length && options.to === undefined)
    throw new UsageError('give at least one file or directory')
  if (!paths.length && options.name === undefined && options.description === undefined)
    throw new UsageError('give files to add, or -n/--name or -d/--description to change the Asset')
  if (!paths.length)
    return exchange(
      options.runtime,
      {
        action: 'describe',
        id: options.to,
        ...(options.name !== undefined ? { name: options.name } : {}),
        ...(options.description !== undefined ? { description: options.description } : {}),
      },
      async (current) => void (await answer(current)),
    )
  const files = await collect(paths)
  return exchange(
    options.runtime,
    {
      action: 'push',
      files: files.map((file) => ({
        path: file.path,
        size: file.size,
        originPath: file.connection,
      })),
      ...(options.to !== undefined ? { to: options.to } : {}),
      ...(options.name !== undefined ? { name: options.name } : {}),
      ...(options.description !== undefined ? { description: options.description } : {}),
      ...(options.replace ? { replace: true } : {}),
    },
    async (current) => {
      await answer(current)
      for (const file of files) {
        const handle = await open(file.connection, constants.O_RDONLY | constants.O_NOFOLLOW)
        try {
          let sent = 0
          for await (const chunk of handle.createReadStream({
            autoClose: false,
          }) as AsyncIterable<Buffer>) {
            sent += chunk.length
            if (sent > file.size) throw new CanvasError(`${file.path} changed while it was sent`)
            if (!current.socket.write(chunk)) await writable(current.socket)
            if (current.socket.destroyed) throw new CanvasError('Canvas connection closed')
          }
          if (sent !== file.size) throw new CanvasError(`${file.path} changed while it was sent`)
        } finally {
          await handle.close()
        }
      }
      const done = await answer(current, 10 * 60_000)
      const changed = Array.isArray(done.changed) ? done.changed.length : 0,
        unchanged = Array.isArray(done.unchanged) ? (done.unchanged as string[]) : []
      process.stdout.write(`${done.id}\n`)
      if (process.stderr.isTTY)
        process.stderr.write(
          `canvas: ${options.to ? 'updated' : 'created'} Asset with ${changed} file${changed === 1 ? '' : 's'}\n`,
        )
      for (const path of unchanged) process.stderr.write(`canvas: unchanged: ${path}\n`)
    },
  )
}

const time = (ms: number) => new Date(ms).toISOString().replace('T', ' ').slice(0, 16)

export function list(options: { all?: boolean; runtime?: Runtime }) {
  return exchange(
    options.runtime,
    { action: 'list', ...(options.all ? { all: true } : {}) },
    async (current) => {
      const reply = await answer(current)
      const assets = Array.isArray(reply.assets)
        ? (reply.assets as Array<Record<string, unknown>>)
        : []
      for (const asset of assets)
        process.stdout.write(
          `${asset.id}  ${time(Number(asset.updatedAt))}  ${String(asset.files).padStart(4)} file${asset.files === 1 ? ' ' : 's'}  ${formatBytes(Number(asset.size)).padStart(10)}  ${String(asset.title).replace(/[\x00-\x1f\x7f-\x9f]/gu, ' ')}\n`,
        )
    },
  )
}

export function show(id: string, options: { runtime?: Runtime }) {
  return exchange(options.runtime, { action: 'show', id }, async (current) => {
    const reply = await answer(current)
    const asset = reply.asset as {
      name: string
      description: string
      files: Array<{
        path: string
        versions: Array<{ version: number; size: number; createdAt: number }>
      }>
    }
    process.stdout.write(`${String(asset.name).replace(/[\x00-\x1f\x7f-\x9f]/gu, ' ')}\n`)
    if (asset.description)
      process.stdout.write(
        `${asset.description.replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/gu, ' ')}\n\n`,
      )
    for (const file of asset.files) {
      const [current_, ...older] = file.versions
      process.stdout.write(
        `${file.path.replace(/[\x00-\x1f\x7f-\x9f]/gu, ' ')}  v${current_!.version}  ${formatBytes(current_!.size)}  ${time(current_!.createdAt)}\n`,
      )
      for (const version of older)
        process.stdout.write(
          `  v${version.version}  ${formatBytes(version.size)}  ${time(version.createdAt)}\n`,
        )
    }
  })
}

/** A fresh private folder in this machine's Canvas inbox, named for the Asset. */
async function inboxFolder(id: string) {
  const base = join(homedir(), '.local/share/canvas/inbox')
  await mkdir(base, { recursive: true, mode: 0o700 })
  const folder = join(base, `${randomBytes(4).toString('hex')}_${id}`)
  await mkdir(folder, { mode: 0o700 })
  return folder
}

export async function pull(
  id: string,
  paths: string[],
  options: { output?: string; version?: number; runtime?: Runtime },
) {
  if (options.version !== undefined && paths.length !== 1)
    throw new UsageError('--version needs exactly one path')
  return exchange(
    options.runtime,
    {
      action: 'pull',
      id,
      ...(paths.length ? { paths } : {}),
      ...(options.version !== undefined ? { fileVersion: options.version } : {}),
    },
    async (current) => {
      const reply = await answer(current)
      const files = (reply.files as Array<{ path: string; size: number }>) ?? []
      const root = options.output
        ? resolve(options.output)
        : await inboxFolder(typeof reply.name === 'string' && reply.name ? reply.name : id)
      const targets = files.map((file) => {
        const target = resolve(root, ...file.path.split('/')),
          inside = relative(root, target)
        if (!inside || inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside))
          throw new CanvasError(
            `refusing a path outside the destination: ${JSON.stringify(file.path)}`,
          )
        return target
      })
      // Nothing is written when anything would be overwritten.
      for (const target of targets)
        if (
          await lstat(target).then(
            () => true,
            () => false,
          )
        )
          throw new CanvasError(`already exists: ${target}`)
      const written: string[] = []
      try {
        for (const [index, file] of files.entries()) {
          const target = targets[index]!,
            partial = `${target}.${randomBytes(4).toString('hex')}.canvas-part`
          await mkdir(dirname(target), { recursive: true })
          const output = createWriteStream(partial, { flags: 'wx', mode: 0o600 })
          written.push(partial)
          for await (const chunk of current.lines.bytes(file.size)) {
            if (!output.write(chunk)) await writable(output)
          }
          await new Promise<void>((resolve, reject) =>
            output.end((error?: Error | null) => (error ? reject(error) : resolve())),
          )
          // A link never replaces a file that appeared meanwhile, as a rename would.
          await link(partial, target).catch((error: NodeJS.ErrnoException) => {
            throw error.code === 'EEXIST' ? new CanvasError(`already exists: ${target}`) : error
          })
          written[written.length - 1] = target
          await rm(partial, { force: true })
        }
      } catch (error) {
        for (const path of written) await rm(path, { force: true })
        throw error
      }
      for (const target of targets) process.stdout.write(`${target}\n`)
    },
  )
}

export function remove(id: string, paths: string[], options: { runtime?: Runtime }) {
  return exchange(
    options.runtime,
    { action: 'rm', id, ...(paths.length ? { paths } : {}) },
    async (current) => {
      const reply = await answer(current)
      if (process.stderr.isTTY)
        process.stderr.write(
          reply.deleted
            ? 'canvas: Asset deleted; it can be restored from Canvas for a few seconds\n'
            : `canvas: removed ${(reply.removed as string[]).length} file(s)\n`,
        )
    },
  )
}
