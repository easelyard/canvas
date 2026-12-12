// This machine's Canvas configuration: the one instance it is paired with, and its token.
import { constants } from 'node:fs'
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { homedir, platform } from 'node:os'
import { dirname, join } from 'node:path'
import { z } from 'zod'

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

/** Whether another Canvas instance already owns this machine. */
export const pairsAnotherInstance = (existing: ConnectConfig | undefined, connectionId: string) =>
  !!existing && existing.connectionId !== connectionId

/** The one refusal every layer repeats for that rule, naming the instance that holds the machine. */
export const alreadyPaired = (name: string) =>
  `This machine is already connected to ${name}; pass --replace to move it`

/** The saved configuration, or undefined when this machine is not connected. */
export async function readConfig(path = configPath()): Promise<ConnectConfig | undefined> {
  let value: unknown
  try {
    value = JSON.parse(await readFile(path, 'utf8'))
  } catch {
    return undefined
  }
  const parsed = configSchema.safeParse(value)
  if (!parsed.success) throw new Error('The Canvas connection is invalid; pair this machine again')
  return parsed.data
}

export async function saveConfig(config: ConnectConfig, path = configPath()) {
  const directory = dirname(path)
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const temporary = join(directory, `.connect.${randomBytes(8).toString('hex')}.tmp`)
  const file = await open(
    temporary,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL,
    0o600,
  )
  try {
    await file.writeFile(JSON.stringify(config) + '\n')
    await file.sync()
    await file.close()
    await rename(temporary, path)
  } finally {
    await file.close().catch(() => {})
    await rm(temporary, { force: true })
  }
}
