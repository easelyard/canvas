// `canvas internal <operation>`: what the Canvas server runs on a connected machine.
import { localCoreSocket } from '../server/core/endpoint.ts'
import { localHerdrSockets } from '../server/herdr/api.ts'
import { readFileTo, regularFiles } from './internal/files.ts'
import { removeInboxFiles, writeInboxFile } from './internal/inbox.ts'
import { install, ready } from './internal/install.ts'
import { Refusal } from './internal/refusal.ts'
import { bridgeRecord, reverseSockets } from './internal/sockets.ts'
import { realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { quoteSegment, serveStatic } from './static-server.ts'

async function stdinText(limit = 1024 * 1024) {
  let text = ''
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    text += chunk.toString('utf8')
    if (text.length > limit) throw new Refusal('Request is too large')
  }
  return text
}

const print = (value: unknown) => void process.stdout.write(JSON.stringify(value) + '\n')

/** Serves a preview root: on $PORT for capture, or on a free port named on stdout for Canvas. */
async function servePreview(root: string | undefined, managedPath: string | undefined) {
  if (!root) throw new Refusal('A preview root is required')
  const managed = managedPath !== undefined
  const server = await serveStatic(root, managed ? 0 : Number(process.env.PORT))
  if (managed) {
    print({ port: (server.address() as { port: number }).port, path: managedPath })
    process.stdin.resume()
    process.stdin.once('end', () => server.close())
    process.stdin.once('close', () => server.close())
  }
  await new Promise((resolve) => server.once('close', resolve))
}

/** Serves a file's directory, naming the file's own path, for an HTML or Markdown connection preview. */
async function serveFilePreview(file: string | undefined) {
  let target: string
  try {
    const path = file?.startsWith('~/') ? join(homedir(), file.slice(2)) : file || ''
    target = await realpath(path)
    if (!(await stat(target)).isFile()) throw new Error()
  } catch {
    throw new Refusal('Connection file unavailable')
  }
  await servePreview(dirname(target), '/' + quoteSegment(basename(target)))
}

const operations: Record<string, (args: string[]) => Promise<void>> = {
  'herdr-sockets': async ([location]) => print(await localHerdrSockets(JSON.parse(location!))),
  'core-socket': async ([location]) =>
    print({ socket: await localCoreSocket(JSON.parse(location!)) }),
  'reverse-sockets': async ([operation, entries]) =>
    print(await reverseSockets(operation, entries)),
  'bridge-registry': async ([operation]) =>
    void process.stdout.write((await bridgeRecord(operation, await stdinText())) + '\n'),
  'inbox-write': ([name, size]) => writeInboxFile(name, size),
  'inbox-remove': ([paths]) => removeInboxFiles(paths),
  'read-file': ([path]) => readFileTo(path, process.stdout),
  'check-files': async () => print(await regularFiles(JSON.parse(await stdinText()))),
  'serve-preview': ([root]) => servePreview(root, undefined),
  'serve-file-preview': ([file]) => serveFilePreview(file),
  ready: async ([node]) => print(await ready(node, process.argv[1]!)),
  install: async ([hash, node]) => print(await install(hash, node, process.argv[1]!)),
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
      (error instanceof Refusal || error instanceof Error
        ? error.message.split('\n')[0]
        : 'Canvas operation failed') + '\n',
    )
    return 1
  }
}
