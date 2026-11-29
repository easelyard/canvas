#!/usr/bin/env node
// The `canvas` command: the server, and the commands a connected terminal runs.
import { parseArgs, type ParseArgsConfig } from 'node:util'
import { buildInfo } from '../server/build-info.ts'
import { captureApplication, previewApplication, type CaptureOptions } from './capture.ts'
import * as assets from './assets.ts'
import { internal } from './internal.ts'
import { openPath, openUrl } from './open.ts'
import { CanvasError, handOff, UsageError, type Runtime } from './terminal.ts'

const routing = `Routing uses HERDR_SOCKET_PATH and HERDR_PANE_ID, or HC_TERMINAL_SOCKET and HC_TERMINAL_ID,
from this process. A daemon must receive the originating pane's values for each invocation.`

const help = `Usage: canvas [serve | open [--preview] <path-or-url> | assets <command> | preview [directory] | capture [options] <command> | version]

  serve       Start Canvas (default)
  open        Preview a file, open a directory or URL from a connected herdr pane
  assets      Keep files in Canvas and take them back (canvas assets --help)
  preview     Serve a directory and preview its static website in this terminal
  capture     Run a command and show its loopback Web UI in this terminal
  version     Print the installed version
  --help      Show this help

${routing}

Preview examples:
  canvas preview ./site
  canvas open --preview ./site/page.html
  canvas open --preview --preview-root ./project ./project/docs/readme.md

Capture examples:
  canvas capture npm start
  canvas capture -c 'node server.js --port "$PORT"'
Use canvas capture --help for ports, environment and readiness options.
`

const assetsHelp = `Usage: canvas assets <command> [options]

  push <path…> [-m TEXT]                    keep files and folders as a new Asset of this terminal
  push --to ID [<path…>] [-m TEXT] [--replace]
                                            add files to an Asset, or only change its description;
                                            --replace keeps a changed file as a new version
  list [--all]                              this terminal's Assets, or every Asset
  show ID                                   an Asset's files and kept versions
  pull ID [<path…>] [--version N] [-o DIR]  copy files here (default: a new folder in the inbox)
  rm --from ID [<path…>]                    remove files, or the whole Asset

Each command accepts --runtime {hc,herdr}. ${routing.replace('\n', ' ')}
`

const runtimeOption = {
  runtime: {
    type: 'string',
    help: 'select the originating runtime in nested terminals (hc or herdr)',
  },
} as const

interface Command {
  usage: string
  description: string
  options: Record<
    string,
    { type: 'string' | 'boolean'; short?: string; multiple?: boolean; help: string; value?: string }
  >
  epilog?: string
}

const commands: Record<'open' | 'preview' | 'capture', Command> = {
  open: {
    usage: 'canvas open [--runtime {hc,herdr}] [--preview] [--preview-root ROOT] path',
    description: 'Open a file, folder or HTTP(S) address in Canvas.',
    options: {
      ...runtimeOption,
      preview: {
        type: 'boolean',
        help: 'serve a local file or directory in this terminal using capture',
      },
      'preview-root': {
        type: 'string',
        value: 'ROOT',
        help: "explicit resource root for --preview (default: the selected file's directory)",
      },
    },
    epilog: routing,
  },
  preview: {
    usage: 'canvas preview [--runtime {hc,herdr}] [--preview-root ROOT] [path]',
    description:
      'Serve a directory and preview its static website (default: the current directory).',
    options: {
      ...runtimeOption,
      'preview-root': {
        type: 'string',
        value: 'ROOT',
        help: 'explicit resource root (default: the selected directory)',
      },
    },
    epilog:
      'Uses capture in a connected terminal. Return keeps the server running; Stop app or Ctrl+C stops it.\nRelative URLs work under the capture prefix; root-relative URLs require site support for that prefix.',
  },
  capture: {
    usage: 'canvas capture [options] command [args...]',
    description: 'Run a command and display its Web UI in this terminal.',
    options: {
      port: {
        type: 'string',
        value: 'PORT',
        help: 'use this loopback port instead of assigning PORT',
      },
      title: { type: 'string', value: 'TITLE', help: 'application title shown on the terminal' },
      'bootstrap-file': {
        type: 'string',
        value: 'FILE',
        help: 'private auth/bootstrap JSON containing launchUrl (not a readiness probe)',
      },
      ready: {
        type: 'string',
        value: '{http,tcp}',
        help: 'HTTP response (default) or TCP listener readiness',
      },
      probe: {
        type: 'string',
        value: 'PATH',
        help: 'HTTP path that must return 2xx before capture, e.g. /health',
      },
      'probe-command': {
        type: 'string',
        value: 'COMMAND',
        help: 'explicit shell readiness command; exit 0 means ready, with PORT set to the selected port',
      },
      env: {
        type: 'string',
        multiple: true,
        value: 'NAME=VALUE',
        help: 'child-only environment override; named variables expand after PORT injection',
      },
      shell: {
        type: 'string',
        short: 'c',
        value: 'SCRIPT',
        help: 'run this explicit shell script instead of a command',
      },
      timeout: {
        type: 'string',
        value: 'SECONDS',
        help: 'startup deadline in seconds (default 120)',
      },
      ...runtimeOption,
    },
    epilog:
      'PORT and CANVAS_CAPTURE_PORT are provided to the command. Command arguments are passed unchanged.\nUse -c \'node server.js --port "$PORT"\' for explicit shell expansion.\nOnly --env values expand named variables; $$ means a literal $. Options must precede the command.',
  },
}

function usage(name: keyof typeof commands) {
  const command = commands[name]
  const options = Object.entries(command.options).map(([option, spec]) => {
    const flag = `${spec.short ? `-${spec.short}, ` : ''}--${option}${spec.value ? ` ${spec.value}` : ''}`
    return `  ${flag.padEnd(28)} ${spec.help}`
  })
  return `usage: ${command.usage}\n\n${command.description}\n\noptions:\n  -h, --help                   show this help message and exit\n${options.join('\n')}\n${command.epilog ? `\n${command.epilog}\n` : ''}`
}

/** Options first; everything from the first positional on belongs to the captured command. */
function split(args: string[], command: Command) {
  const options: string[] = []
  for (let at = 0; at < args.length; at++) {
    const value = args[at]!
    if (value === '--') return { options, rest: args.slice(at + 1) }
    if (!value.startsWith('-') || value === '-') return { options, rest: args.slice(at) }
    options.push(value)
    const name = value.startsWith('--') ? value.slice(2) : undefined
    const spec = name
      ? command.options[name]
      : Object.values(command.options).find((option) => `-${option.short}` === value)
    if (spec?.type === 'string' && !value.includes('=') && at + 1 < args.length)
      options.push(args[++at]!)
  }
  return { options, rest: [] }
}

function parse(name: keyof typeof commands, args: string[]) {
  const command = commands[name]
  const config: ParseArgsConfig = {
    args,
    allowPositionals: name !== 'capture',
    strict: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      ...Object.fromEntries(
        Object.entries(command.options).map(([key, spec]) => [
          key,
          {
            type: spec.type,
            ...(spec.short ? { short: spec.short } : {}),
            ...(spec.multiple ? { multiple: true } : {}),
          },
        ]),
      ),
    },
  }
  try {
    const parsed = parseArgs(config)
    return {
      values: parsed.values as Record<string, string | boolean | string[] | undefined>,
      positionals: parsed.positionals,
    }
  } catch (error) {
    throw new UsageError((error as Error).message.split('\n')[0]!)
  }
}

const runtimeOf = (value: unknown): Runtime | undefined => {
  if (value === undefined) return
  if (value === 'hc' || value === 'herdr') return value
  throw new UsageError("argument --runtime: invalid choice (choose from 'hc', 'herdr')")
}

async function run(name: keyof typeof commands, args: string[]): Promise<number> {
  const { options, rest } =
    name === 'capture' ? split(args, commands.capture) : { options: args, rest: [] }
  const { values, positionals } = parse(name, options)
  if (values.help) {
    process.stdout.write(usage(name))
    return 0
  }
  const runtime = runtimeOf(values.runtime)
  await handOff(runtime)
  if (name === 'capture') {
    const number = (value: unknown, fallback?: number) => {
      if (value === undefined) return fallback
      const parsed = Number(value)
      if (typeof value !== 'string' || !value.trim() || Number.isNaN(parsed))
        throw new UsageError(`invalid number: '${String(value)}'`)
      return parsed
    }
    const port = number(values.port)
    if (port !== undefined && !Number.isInteger(port))
      throw new UsageError(`argument --port: invalid int value: '${values.port}'`)
    const ready = (values.ready as string | undefined) ?? 'http'
    if (ready !== 'http' && ready !== 'tcp')
      throw new UsageError("argument --ready: invalid choice (choose from 'http', 'tcp')")
    const options: CaptureOptions = {
      command: rest,
      ...(values.shell !== undefined ? { shell: values.shell as string } : {}),
      ...(port !== undefined ? { port } : {}),
      ...(values.title !== undefined ? { title: values.title as string } : {}),
      ...(values['bootstrap-file'] !== undefined
        ? { bootstrapFile: values['bootstrap-file'] as string }
        : {}),
      ready,
      ...(values.probe !== undefined ? { probe: values.probe as string } : {}),
      ...(values['probe-command'] !== undefined
        ? { probeCommand: values['probe-command'] as string }
        : {}),
      env: (values.env as string[] | undefined) ?? [],
      timeout: number(values.timeout, 120)!,
      ...(runtime ? { runtime } : {}),
    }
    return captureApplication(options)
  }
  if (positionals.length > 1)
    throw new UsageError(`unrecognized arguments: ${positionals.slice(1).join(' ')}`)
  const previewRoot = values['preview-root'] as string | undefined
  if (name === 'preview')
    return previewApplication(positionals[0] ?? '.', { preview: 'directory', previewRoot, runtime })
  const [path] = positionals
  if (path === undefined) throw new UsageError('the following arguments are required: path')
  if (values.preview) return previewApplication(path, { preview: 'file', previewRoot, runtime })
  if (previewRoot) throw new UsageError('--preview-root requires --preview')
  if (/^https?:\/\//iu.test(path)) await openUrl(path, runtime)
  else await openPath(path, runtime)
  return 0
}

const failure: Record<keyof typeof commands, (preview: boolean) => string> = {
  capture: () => 'capture failed',
  preview: () => 'preview failed',
  open: (preview) => (preview ? 'preview failed' : 'file transfer failed'),
}

async function assetsCommand(argv: string[]): Promise<number> {
  const [action, ...args] = argv
  if (!action || ['--help', '-h', 'help'].includes(action)) {
    ;(action ? process.stdout : process.stderr).write(assetsHelp)
    return action ? 0 : 2
  }
  try {
    const { values, positionals } = (() => {
      try {
        return parseArgs({
          args,
          allowPositionals: true,
          strict: true,
          options: {
            help: { type: 'boolean', short: 'h' },
            runtime: { type: 'string' },
            message: { type: 'string', short: 'm' },
            to: { type: 'string' },
            from: { type: 'string' },
            replace: { type: 'boolean' },
            all: { type: 'boolean' },
            version: { type: 'string' },
            output: { type: 'string', short: 'o' },
          },
        })
      } catch (error) {
        throw new UsageError((error as Error).message.split('\n')[0]!)
      }
    })()
    if (values.help) {
      process.stdout.write(assetsHelp)
      return 0
    }
    const runtime = runtimeOf(values.runtime)
    // Assets work outside any pane too (a daemon, a tmux-like session): for the connection alone.
    await handOff(runtime, true)
    const allowed: Record<string, string[]> = {
      push: ['message', 'to', 'replace', 'runtime'],
      list: ['all', 'runtime'],
      show: ['runtime'],
      pull: ['version', 'output', 'runtime'],
      rm: ['from', 'runtime'],
    }
    if (!allowed[action]) throw new UsageError(`unknown assets command: ${action}`)
    const extra = Object.keys(values).filter((key) => !allowed[action]!.includes(key))
    if (extra.length) throw new UsageError(`--${extra[0]} does not apply to assets ${action}`)
    const id = (value: unknown) => {
      if (typeof value !== 'string' || !/^[0-9a-f-]{36}$/iu.test(value))
        throw new UsageError('an Asset ID is required')
      return value.toLowerCase()
    }
    if (action === 'push')
      await assets.push(positionals, {
        ...(values.to !== undefined ? { to: id(values.to) } : {}),
        ...(values.message !== undefined ? { description: values.message as string } : {}),
        replace: !!values.replace,
        runtime,
      })
    else if (action === 'list') {
      if (positionals.length) throw new UsageError('assets list takes no paths')
      await assets.list({ all: !!values.all, runtime })
    } else if (action === 'show') {
      if (positionals.length !== 1) throw new UsageError('assets show takes one Asset ID')
      await assets.show(id(positionals[0]), { runtime })
    } else if (action === 'pull') {
      const [asset, ...paths] = positionals
      const version = values.version === undefined ? undefined : Number(values.version)
      if (version !== undefined && !(Number.isInteger(version) && version > 0))
        throw new UsageError('--version needs a positive number')
      await assets.pull(id(asset), paths, {
        ...(values.output !== undefined ? { output: values.output as string } : {}),
        ...(version !== undefined ? { version } : {}),
        runtime,
      })
    } else await assets.remove(id(values.from), positionals, { runtime })
    return 0
  } catch (error) {
    if (error instanceof UsageError) {
      process.stderr.write(`${assetsHelp}canvas assets: error: ${error.message}\n`)
      return 2
    }
    process.stderr.write(
      `canvas: ${error instanceof CanvasError ? error.message : 'Asset request failed'}\n`,
    )
    return 1
  }
}

async function main(argv: string[]): Promise<number> {
  const [command = 'serve', ...args] = argv
  if (
    ['--help', '-h', 'help'].includes(command) ||
    (command === 'serve' && args.length === 1 && ['--help', '-h'].includes(args[0]!))
  ) {
    process.stdout.write(help)
    return 0
  }
  if (['version', '--version', '-v'].includes(command) && !args.length) {
    console.log(buildInfo.version)
    return 0
  }
  if (command === 'serve' && !args.length) {
    await import('../server/main.ts')
    return -1
  }
  if (command === 'internal') return internal(args)
  if (command === 'assets') return assetsCommand(args)
  if (
    (command !== 'open' && command !== 'preview' && command !== 'capture') ||
    (command === 'open' && !args.length)
  ) {
    process.stderr.write(
      `canvas: ${command === 'open' ? 'open requires a file, directory or URL' : 'unknown command or arguments'}\n${help}`,
    )
    return 2
  }
  if (command !== 'capture')
    process.once('SIGINT', () => {
      process.stderr.write('canvas: cancelled\n')
      process.exit(130)
    })
  try {
    return await run(command, args)
  } catch (error) {
    if (error instanceof UsageError) {
      process.stderr.write(`${usage(command)}canvas ${command}: error: ${error.message}\n`)
      return 2
    }
    process.stderr.write(
      `canvas: ${error instanceof CanvasError ? error.message : failure[command](args.includes('--preview'))}\n`,
    )
    return 1
  }
}

const code = await main(process.argv.slice(2))
// A started server keeps the process alive; every command sets its own status.
if (code >= 0) process.exitCode = code
