// This machine's Canvas configuration: the one instance it is paired with, and its token.
import { link, mkdir, open, readFile, rename, rm } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { homedir, platform } from 'node:os'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { CanvasError } from './terminal.ts'

export type ConnectEndpoint = { url: string } | { unix: string }

export interface ConnectConfig {
  endpoint: ConnectEndpoint
  token: string
  connectionId: string
  name: string
}

export const configSchema = z
  .object({
    endpoint: z.union([
      z.object({ url: z.string().url() }).strict(),
      z.object({ unix: z.string().startsWith('/') }).strict(),
    ]),
    token: z.string().regex(/^[A-Za-z0-9_-]{32,128}$/u),
    connectionId: z.string().min(1),
    name: z.string().min(1),
  })
  .strict()

export function configPath() {
  const base =
    platform() === 'win32'
      ? process.env.APPDATA || join(homedir(), 'AppData', 'Roaming')
      : process.env.XDG_CONFIG_HOME || join(homedir(), '.config')
  return join(base, 'canvas', 'connect.json')
}

/** The one refusal every layer repeats for that rule, naming the instance that holds the machine. */
export const alreadyPaired = (name: string) =>
  `This machine is already connected to ${name}; pass --replace to move it`

/** The saved configuration, or undefined when this machine is not connected. */
export async function readConfig(path = configPath()): Promise<ConnectConfig | undefined> {
  let value: unknown
  try {
    value = JSON.parse(await readFile(path, 'utf8'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw new CanvasError('Cannot read Canvas configuration; pair this machine again')
  }
  const parsed = configSchema.safeParse(value)
  if (!parsed.success)
    throw new CanvasError('The Canvas connection is invalid; pair this machine again')
  return parsed.data
}

export async function saveConfig(config: ConnectConfig, path = configPath(), replace = false) {
  const directory = dirname(path)
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const temporary = join(directory, `.connect.${randomBytes(8).toString('hex')}.tmp`)
  const file = await open(temporary, 'wx', 0o600)
  try {
    await file.writeFile(JSON.stringify(config) + '\n')
    await file.sync()
    await file.close()
    if (!replace) {
      // Publish a complete first configuration without overwriting a racing claim.
      try {
        await link(temporary, path)
        return
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      }
      const existing = await readConfig(path)
      if (existing && existing.connectionId !== config.connectionId)
        throw new CanvasError(alreadyPaired(existing.name))
    }
    await rename(temporary, path)
  } finally {
    await file.close().catch(() => {})
    await rm(temporary, { force: true })
  }
}
