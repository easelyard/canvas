#!/usr/bin/env node
import { Command, InvalidArgumentError, Option } from '@commander-js/extra-typings'
import { CommanderError } from 'commander'
import { buildInfo } from '../server/build-info.ts'
import { parseId } from '../shared/ids.ts'
import * as assets from './assets.ts'
import { captureApplication, previewApplication } from './capture.ts'
import { pairCanvas, runForeground } from './connect.ts'
import { doctor } from './doctor.ts'
import { internal } from './internal.ts'
import { openPath, openUrl } from './open.ts'
import { index, number, fromTerminal, requiredSession, routedFromTerminal } from './options.ts'
import { registerSkills } from './skills.ts'
import { CanvasError, UsageError } from './errors.ts'
import type { OriginOptions } from './terminal.ts'
import { registerAutomation } from './workspace.ts'

const routing = `
Some commands act on the terminal they run in. They find it from HERDR_SOCKET_PATH and
HERDR_PANE_ID in herdr, or HC_TERMINAL_SOCKET and HC_TERMINAL_ID in Core; when both are set, choose
with --origin-runtime. To use another terminal of this connection, pass its ID with --terminal or
set CANVAS_TERMINAL. Run canvas doctor to see which terminal is used.`

function assetId(value: string) {
  const id = parseId('asset', value)
  if (!id) throw new InvalidArgumentError('Expected an Asset ID from assets ls.')
  return id
}

function registerAssets(parent: Command, automated = false) {
  const group = parent.command('assets').description('Store and retrieve files and folders')
  const route = ({ terminal, originRuntime, session }: OriginOptions & { session?: string }) => ({
    terminal,
    originRuntime,
    session: automated || session !== undefined ? requiredSession(session) : undefined,
  })

  routedFromTerminal(group.command('push [paths...]'))
    .description('Create an Asset or update an existing one')
    .option('--to <asset>', 'update this Asset', assetId)
    .option('-n, --name <name>', 'Asset name')
    .option('-d, --description <text>', 'Asset description')
    .option('--replace', 'keep changed files as new versions')
    .action((paths, options) => assets.push(paths, { ...options, ...route(options) }))
  routedFromTerminal(group.command('ls'))
    .description('List Assets from this terminal or connection')
    .option('--all', 'include every accessible Asset')
    .action((options) => assets.list({ ...route(options), all: options.all }))
  routedFromTerminal(group.command('show').argument('<asset>', 'Asset ID', assetId))
    .description('Show files and versions')
    .action((id, options) => assets.show(id, route(options)))
  routedFromTerminal(
    group.command('pull').argument('<asset>', 'Asset ID', assetId).argument('[paths...]'),
  )
    .description('Copy files to a new folder in the inbox or a selected directory')
    .option('--version <n>', 'version of a single file', index)
    .option('-o, --output <dir>', 'destination directory')
    .action((id, paths, options) => assets.pull(id, paths, { ...options, ...route(options) }))
  routedFromTerminal(group.command('rm [paths...]'))
    .description('Remove files, or the entire Asset when no paths are given')
    .requiredOption('--from <asset>', 'Asset to update or remove', assetId)
    .action((paths, options) => assets.remove(options.from, paths, route(options)))
}

const program = new Command('canvas')
  .version(buildInfo.version, '-v, --version')
  .enablePositionalOptions()
  .exitOverride()
  .showHelpAfterError('Run the command with --help for usage.')
  .configureHelp({
    optionTerm: (option) => option.flags + (option.mandatory ? ' (required)' : ''),
  })
  .addHelpText('after', routing)

program
  .command('serve')
  .description('Start Canvas (default)')
  .action(async () => {
    await import('../server/main.ts')
  })
program
  .command('version')
  .description('Print the installed version')
  .action(() => console.log(buildInfo.version))
const connect = program
  .command('connect')
  .description('Keep this machine connected to Canvas until interrupted')
  // Commander includes argument values on parse errors. Never echo a pairing URL.
  .configureOutput({
    outputError: (_, write) => write('Usage: canvas connect [pair <url> [--replace]]\n'),
  })
  .action(() => runForeground())
connect
  .command('pair <url>')
  .description('Pair this machine using the URL from Connections')
  .option('--replace', 'replace the saved connection')
  .action(async (url, options) => {
    const config = await pairCanvas(url, options)
    console.log(`canvas: connected to ${config.name}`)
    console.log('Run `canvas connect` to keep this machine available to Canvas.')
  })

routedFromTerminal(program.command('doctor'))
  .description('Show the terminal, connection and permissions used here, and any problems')
  .option('--json', 'print JSON (default when piped)')
  .action(async (options) => {
    process.exitCode = await doctor(options)
  })

function cancelTransfer() {
  process.once('SIGINT', () => {
    process.stderr.write('canvas: cancelled\n')
    process.exit(130)
  })
}

fromTerminal(program.command('open <path>'))
  .description('Open a file, directory or HTTP(S) URL from a connected terminal')
  .option('--preview', 'serve the file as a local website')
  .option('--preview-root <root>', 'root directory for relative links with --preview')
  .addHelpText('after', routing)
  .action(async (path, { preview, previewRoot, ...origin }) => {
    if (preview)
      process.exitCode = await previewApplication(path, {
        preview: 'file',
        previewRoot,
        ...origin,
      })
    else if (previewRoot) throw new UsageError('--preview-root requires --preview')
    else {
      cancelTransfer()
      if (/^https?:\/\//iu.test(path)) await openUrl(path, origin)
      else await openPath(path, origin)
    }
  })
fromTerminal(program.command('preview [path]'))
  .description('Serve and preview a directory (default: current directory)')
  .option('--preview-root <root>', 'root directory for relative links')
  .action(async (path, options) => {
    process.exitCode = await previewApplication(path ?? '.', { preview: 'directory', ...options })
  })

// Only options before the executable belong to Canvas. Even --help after it belongs to the child.
fromTerminal(program.command('capture [command...]'))
  .description('Run a command and display its loopback web UI in this terminal')
  .passThroughOptions()
  .option('--port <n>', 'loopback port (default: assigned PORT)', index)
  .option('--title <title>', 'title shown on the terminal')
  .option('--bootstrap-file <file>', 'private JSON file containing launchUrl')
  .addOption(
    new Option('--ready <mode>', 'readiness check').choices(['http', 'tcp']).default('http'),
  )
  .option('--probe <path>', 'HTTP path that must return 2xx')
  .option('--probe-command <command>', 'shell readiness check that exits with 0')
  .option(
    '--env <name=value>',
    'child variable, repeatable with $PORT expansion',
    (next, all: string[]) => [...all, next],
    [],
  )
  .option('-c, --shell <script>', 'run a shell script instead of an executable')
  .option('--timeout <seconds>', 'startup deadline in seconds', number, 120)
  .addHelpText(
    'after',
    '\nCanvas supplies PORT and CANVAS_CAPTURE_PORT. Options must precede the command.',
  )
  .action(async (command, options) => {
    process.exitCode = await captureApplication({ command, ...options })
  })

registerAssets(program)
const automation = program
  .command('automation')
  .description('Manage terminals, canvases, notes and Assets in a session')
registerAutomation(automation)
registerAssets(automation, true)
registerSkills(program)

async function main(args: string[]) {
  process.stdout.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code !== 'EPIPE') throw error
  })
  const [major, minor, patch] = process.versions.node.split(/[.-]/).map(Number)
  if (major < 26 || (major === 26 && (minor < 15 || (minor === 15 && patch < 1)))) {
    console.error('Canvas requires Node.js 26.15.1 or newer.')
    process.exitCode = 1
    return
  }
  if (args[0] === 'internal') {
    process.exitCode = await internal(args.slice(1))
    return
  }
  try {
    await program.parseAsync(args.length ? args : ['serve'], { from: 'user' })
  } catch (error) {
    if (error instanceof CommanderError) {
      process.exitCode = error.exitCode ? 2 : 0
    } else if (error instanceof UsageError) {
      console.error(`canvas ${args[0]}: error: ${error.message}`)
      process.exitCode = 2
    } else if (error instanceof CanvasError) {
      console.error('canvas:', error.message)
      process.exitCode = 1
    } else {
      if (!args.length || args[0] === 'serve') throw error
      console.error('canvas:', 'command failed')
      process.exitCode = 1
    }
  }
}
await main(process.argv.slice(2))
