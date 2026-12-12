// `canvas internal <operation>`: what launchers and local previews run on this machine.
import { configSchema, readConfig, saveConfig } from './config.ts'
import { install, ready } from './internal/install.ts'
import { Refusal } from './internal/refusal.ts'
import { serveStatic } from './static-server.ts'

async function stdinText(limit = 1024 * 1024) {
  let text = ''
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    text += chunk.toString('utf8')
    if (text.length > limit) throw new Refusal('Request is too large')
  }
  return text
}

const print = (value: unknown) => void process.stdout.write(JSON.stringify(value) + '\n')

/** Serves a preview root on $PORT for `canvas capture` and `canvas preview`. */
async function servePreview(root: string | undefined) {
  if (!root) throw new Refusal('A preview root is required')
  const server = await serveStatic(root, Number(process.env.PORT))
  await new Promise((resolve) => server.once('close', resolve))
}

const operations: Record<string, (args: string[]) => Promise<void>> = {
  'serve-preview': ([root]) => servePreview(root),
  ready: async ([node]) => print(await ready(node, process.argv[1]!)),
  install: async ([hash, node]) => print(await install(hash, node, process.argv[1]!)),
  configure: async (args) => {
    const parsed = configSchema.safeParse(JSON.parse(await stdinText()))
    if (!parsed.success) throw new Refusal('Invalid Canvas connection configuration')
    const existing = await readConfig().catch(() => undefined)
    if (
      existing &&
      existing.connectionId !== parsed.data.connectionId &&
      !args.includes('--replace')
    )
      throw new Refusal(
        `This machine is already connected to ${existing.name}; only one Canvas instance may use it`,
      )
    await saveConfig(parsed.data)
  },
  /** The connection this machine is configured for, as launchers check one instance per machine. */
  configured: async () => {
    const existing = await readConfig().catch(() => undefined)
    print(existing ? { connectionId: existing.connectionId } : {})
  },
}

export async function internal([name, ...args]: string[]): Promise<number> {
  const operation = name && Object.hasOwn(operations, name) ? operations[name] : undefined
  if (!operation) {
    process.stderr.write('Unknown Canvas operation\n')
    return 2
  }
  try {
    await operation(args)
    return 0
  } catch (error) {
    // The server shows this line; a refusal names its reason, anything else stays generic.
    process.stderr.write(
      (error instanceof Error ? error.message.split('\n')[0] : 'Canvas operation failed') + '\n',
    )
    return 1
  }
}
