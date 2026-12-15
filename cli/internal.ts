// `canvas internal <operation>`: what launchers and local previews run on this machine.
import { once } from 'node:events'
import { configSchema, saveConfig } from './config.ts'
import { pairCanvas, runForeground } from './connect.ts'
import { launcherPath, ready, storePayload } from './internal/install.ts'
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
  await once(server, 'close')
}

const operations: Record<string, (args: string[]) => Promise<void>> = {
  'serve-preview': ([root]) => servePreview(root),
  ready: async ([node]) => print(await ready(node, process.argv[1]!)),
  /** The public installer stages this bundle, then lets the normal CLI take over. */
  bootstrap: async ([hash]) => {
    const url = process.env.CANVAS_PAIR_URL
    delete process.env.CANVAS_PAIR_URL
    const payload = await storePayload(hash, process.argv[1]!)
    const config = url ? await pairCanvas(url) : undefined
    const { launcher } = await ready(process.execPath, payload)
    console.log(`canvas: installed ${launcher ? launcherPath() : payload}`)
    if (!launcher)
      console.warn('canvas: launcher left unchanged. Run the installed file with node.')
    if (!config) return
    // The payload moved. Both version checks and self-updates should now see `canvas connect`.
    process.argv = [process.execPath, payload, 'connect']
    await runForeground(config)
  },
  /** The SSH bootstrap claims this machine before changing its launcher or forward. */
  configure: async ([unix, hash]) => {
    const config = configSchema.safeParse({ ...JSON.parse(await stdinText()), endpoint: { unix } })
    if (!config.success) throw new Refusal('Invalid Canvas connection configuration')
    const payload = hash ? await storePayload(hash, process.argv[1]!) : process.argv[1]!
    await saveConfig(config.data)
    await ready(process.execPath, payload)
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
