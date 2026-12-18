#!/usr/bin/env node
// The `canvas` command: the server, and the commands a connected terminal runs.
import { parseArgs, type ParseArgsConfig } from 'node:util'
import { buildInfo } from '../server/build-info.ts'
import { captureApplication, previewApplication, type CaptureOptions } from './capture.ts'
import * as assets from './assets.ts'
import { parseId } from '../shared/ids.ts'
import {
  automationActions,
  automationRequest,
  automationSession,
  printResult,
  sessionVariable,
  type AutomationAction,
  type AutomationRequest,
} from './automation.ts'
import { workspaceCommand, workspaceHelp, layoutSvg } from './workspace.ts'
import { internal } from './internal.ts'
import { connectCommand } from './connect.ts'
import { openPath, openUrl } from './open.ts'
import { CanvasError, UsageError, type Runtime } from './terminal.ts'

const routing = `Routing uses HERDR_SOCKET_PATH and HERDR_PANE_ID, or HC_TERMINAL_SOCKET and HC_TERMINAL_ID,
from this process. A daemon must receive the originating pane's values for each invocation.`

const help = `Usage: canvas [serve | open [--preview] <path-or-url> | connect [pair <url>] | assets <command> | automation <command> | preview [directory] | capture [options] <command> | version]

  serve       Start Canvas (default)
  open        Preview a file, open a directory or URL from a connected herdr pane
  connect     Connect this machine to Canvas, or pair it with a URL
  assets      Keep files in Canvas and take them back (canvas assets --help)
  automation  Inspect and manage the workspace through Canvas (canvas automation --help)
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

Keep files from this terminal in Canvas, and take them back.
Pass --session ID to use an automation session and its permission rules.

  push <path…> [-n NAME] [-d TEXT] [--replace]
      Keep files and folders as a new Asset of this terminal. -n names it (default: the
      first file's name); -d says more underneath the name.
  push --to ID [<path…>] [-n NAME] [-d TEXT] [--replace]
      Add files to an Asset, or only rename or describe it. --replace keeps a changed
      file as a new version instead of refusing it.
  list [--all]                  this terminal's Assets, or every Asset
  show ID                       an Asset's name, description, files and kept versions
  pull ID [<path…>] [--version N] [-o DIR]
                                copy files here (default: a new folder in the inbox,
                                named for the Asset)
  rm --from ID [<path…>]        remove files, or the whole Asset

Examples:
  canvas assets push -n site ./site
  canvas assets push -n build -d 'release 1.2' ./dist
  canvas assets push --to cva_7k2m9q1x4v6n -d 'nightly' ./log
  canvas assets pull cva_7k2m9q1x4v6n -o ./restored

Each command accepts --runtime {hc,herdr}. ${routing.replace('\n', ' ')}
`

const automationHelp = `Usage: canvas automation <command> [options]

  start [--name NAME]                      start a session; prints its id
  end                                      end the session
  status                                   the session's preset, grants and takeovers
  ls                                       the terminals and their ids, with what the session may do
  read TARGET [--lines N]                  the screen and N lines of history above it
  wait TARGET [--timeout S] [--output TEXT] [--quiet N]
                                           until the program stops working, its screen is quiet
                                           for N seconds, or it prints TEXT
  take TARGET                              take a terminal over: needed to type into it
  release TARGET                           give a terminal back
  send TARGET TEXT [--wait] [--timeout S] [--force]
                                           type TEXT and press Enter; says "sent", not what follows
  keys TARGET KEY...                       press keys: enter, esc, tab, up, ctrl+c, ...
  interrupt TARGET [--timeout S]           press the stop key and report what happened

Workspace commands (JSON output)
${workspaceHelp}

Use presence for visible views and devices history DEVICE for recent work.
Use canvases show ID --svg for a geometry preview. Use canvases take before layout,
then release. --manage asks for control of the new resource in this session.
Use notes read to get the version for an edit. A rewrite requires notes take.
Composer needs its own permission. Use composer show with terminal read access for a draft id
and version. Take the terminal before editing its draft. composer append adds a separate section.
Section and task line numbers start at 1. Keep section markers and file tokens intact.
Use canvas automation assets push for files or folders, then canvases add ID ASSET.
Use canvas automation assets --help for all transfer commands.
Terminal commands also accept the terminals prefix.

TARGET is the terminal's id, as canvas automation ls prints it. Every command after start names its
session: --session ID, else $CANVAS_AUTOMATION_SESSION, else CANVAS_AUTOMATION_SESSION=ID in the
nearest .env from here up; an agent whose commands each run in a new shell keeps it there. A
connection runs a few sessions at once (a Canvas setting); start refuses one more. Reads need the
session's preset or a person's answer in Canvas; typing needs a takeover, which a person may refuse
or take back. ls, status, wait, send, keys and interrupt print JSON when piped or with --json.

send answers that the input was submitted; --wait then follows the program's status. A wait with
no --output or --quiet follows the program's status too; --output waits until the screen contains
TEXT, text already on it included; --quiet N waits until the screen has not changed for N seconds,
which is how a TUI's reply ends. --output and --quiet are alternatives.

The operations are Core's (hc send, keys, wait, interrupt). On herdr: send types the text and
Enter at once, without waiting for quiet or for a person's draft, and a wait does not follow it;
wait --output also matches output from before the wait; a wait without --output follows the
pane's agent status (a pane without one counts as working until it exits); interrupt presses the
key and reports no outcome.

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

async function assetsCommand(argv: string[], automated = false): Promise<number> {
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
            session: { type: 'string' },
            name: { type: 'string', short: 'n' },
            description: { type: 'string', short: 'd' },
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
    const route = {
      runtime: runtimeOf(values.runtime),
      session:
        automated || values.session !== undefined
          ? requiredSession('assets', values.session)
          : undefined,
    }
    // Assets work outside any pane too (a daemon, a tmux-like session): for the connection alone.
    const allowed: Record<string, string[]> = {
      push: ['name', 'description', 'to', 'replace', 'runtime'],
      list: ['all', 'runtime'],
      show: ['runtime'],
      pull: ['version', 'output', 'runtime'],
      rm: ['from', 'runtime'],
    }
    if (!allowed[action]) throw new UsageError(`unknown assets command: ${action}`)
    const extra = Object.keys(values).filter(
      (key) => key !== 'session' && !allowed[action]!.includes(key),
    )
    if (extra.length) throw new UsageError(`--${extra[0]} does not apply to assets ${action}`)
    const id = (value: unknown) => {
      const parsed = typeof value === 'string' ? parseId('asset', value) : undefined
      if (!parsed) throw new UsageError('an Asset ID is required')
      return parsed
    }
    if (action === 'push')
      await assets.push(positionals, {
        ...(values.to !== undefined ? { to: id(values.to) } : {}),
        ...(values.name !== undefined ? { name: values.name as string } : {}),
        ...(values.description !== undefined ? { description: values.description as string } : {}),
        replace: !!values.replace,
        ...route,
      })
    else if (action === 'list') {
      if (positionals.length) throw new UsageError('assets list takes no paths')
      await assets.list({ all: !!values.all, ...route })
    } else if (action === 'show') {
      if (positionals.length !== 1) throw new UsageError('assets show takes one Asset ID')
      await assets.show(id(positionals[0]), route)
    } else if (action === 'pull') {
      const [asset, ...paths] = positionals
      const version = values.version === undefined ? undefined : Number(values.version)
      if (version !== undefined && !(Number.isInteger(version) && version > 0))
        throw new UsageError('--version needs a positive number')
      await assets.pull(id(asset), paths, {
        ...(values.output !== undefined ? { output: values.output as string } : {}),
        ...(version !== undefined ? { version } : {}),
        ...route,
      })
    } else await assets.remove(id(values.from), positionals, route)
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

const automationOptions = {
  help: { type: 'boolean', short: 'h' },
  runtime: { type: 'string' },
  session: { type: 'string' },
  name: { type: 'string' },
  lines: { type: 'string' },
  timeout: { type: 'string' },
  output: { type: 'string' },
  quiet: { type: 'string' },
  wait: { type: 'boolean' },
  force: { type: 'boolean' },
  json: { type: 'boolean' },
} as const
/** The options each command takes, and how many arguments: a target, then text or keys. */
const automationArguments: Record<
  AutomationAction,
  { options: string[]; target?: true; rest?: 'text' | 'keys' }
> = {
  start: { options: ['name'] },
  end: { options: [] },
  status: { options: ['json'] },
  ls: { options: ['json'] },
  read: { options: ['lines'], target: true },
  wait: { options: ['timeout', 'output', 'quiet', 'json'], target: true },
  take: { options: [], target: true },
  release: { options: ['json'], target: true },
  send: { options: ['wait', 'timeout', 'force', 'json'], target: true, rest: 'text' },
  keys: { options: ['json'], target: true, rest: 'keys' },
  interrupt: { options: ['timeout', 'json'], target: true },
}

function requiredSession(action: string, value?: string) {
  const named = automationSession(value)
  if (!named)
    throw new UsageError(
      `automation ${action} needs a session: --session ID, $${sessionVariable}, or ${sessionVariable}=ID in a .env here or above (canvas automation start prints the ID)`,
    )
  const session = parseId('session', named.value)
  if (!session)
    throw new UsageError(`${named.from} is not a session id canvas automation start printed`)
  return session
}

async function automationCommand(argv: string[]): Promise<number> {
  if (argv[0] === 'assets') return assetsCommand(argv.slice(1), true)
  if (
    argv[0] === 'terminals' &&
    !['start', 'end', 'status'].includes(argv[1]!) &&
    (automationActions as readonly string[]).includes(argv[1]!)
  )
    argv = argv.slice(1)
  const [action, ...args] = argv
  if (!action || ['--help', '-h', 'help'].includes(action)) {
    ;(action ? process.stdout : process.stderr).write(automationHelp)
    return action ? 0 : 2
  }
  try {
    if (args.includes('--help') || args.includes('-h')) {
      process.stdout.write(automationHelp)
      return 0
    }
    const workspace = workspaceCommand(argv)
    if (workspace) {
      const { session, runtime, svg, ...input } = workspace
      const reply = await automationRequest(
        { action: 'workspace', session: requiredSession(action, session), ...input },
        runtimeOf(runtime),
      )
      if (svg) process.stdout.write(layoutSvg(reply))
      else printResult('workspace', reply, true)
      return 0
    }
    if (!(automationActions as readonly string[]).includes(action))
      throw new UsageError(`unknown automation command: ${action}`)
    const command = automationArguments[action as AutomationAction]
    let parsed
    try {
      parsed = parseArgs({ args, allowPositionals: true, strict: true, options: automationOptions })
    } catch (error) {
      throw new UsageError((error as Error).message.split('\n')[0]!)
    }
    const { values, positionals } = parsed
    if (values.help) {
      process.stdout.write(automationHelp)
      return 0
    }
    // A session starts without one; every other command names its own.
    const accepted = ['runtime', ...(action === 'start' ? [] : ['session']), ...command.options]
    const extra = Object.keys(values).filter((key) => !accepted.includes(key))
    if (extra.length) throw new UsageError(`--${extra[0]} does not apply to automation ${action}`)
    const number = (name: 'lines' | 'timeout' | 'quiet', integer: boolean) => {
      const value = values[name]
      if (value === undefined) return undefined
      const parsed = Number(value)
      if (
        !value.trim() ||
        !Number.isFinite(parsed) ||
        parsed < 0 ||
        (integer && !Number.isInteger(parsed))
      )
        throw new UsageError(`--${name} needs a ${integer ? 'whole ' : ''}number`)
      return parsed
    }
    const [target, ...rest] = positionals
    const quiet = values.quiet === undefined ? undefined : number('quiet', false)
    if (quiet !== undefined && quiet <= 0) throw new UsageError('--quiet needs a positive number')
    if (quiet !== undefined && values.output !== undefined)
      throw new UsageError('automation wait takes --output or --quiet, not both')
    if (command.target ? !target : positionals.length)
      throw new UsageError(
        command.target
          ? `automation ${action} needs a TARGET`
          : `automation ${action} takes no arguments`,
      )
    if (
      command.rest === 'text'
        ? rest.length !== 1
        : command.rest === 'keys'
          ? !rest.length
          : rest.length
    )
      throw new UsageError(
        command.rest === 'text'
          ? 'automation send takes TARGET and one TEXT'
          : command.rest === 'keys'
            ? 'automation keys needs at least one KEY'
            : `unrecognized arguments: ${rest.join(' ')}`,
      )
    // Every command after start names its session: none is guessed from where it runs.
    const session = action === 'start' ? undefined : requiredSession(action, values.session)
    const request: AutomationRequest = {
      action: action as AutomationAction,
      ...(session !== undefined ? { session } : {}),
      ...(values.name !== undefined ? { name: values.name } : {}),
      ...(target !== undefined ? { target } : {}),
      ...(values.lines !== undefined ? { lines: number('lines', true) } : {}),
      ...(values.timeout !== undefined ? { timeout: number('timeout', false) } : {}),
      ...(values.output !== undefined ? { output: values.output } : {}),
      ...(quiet !== undefined ? { quiet } : {}),
      ...(command.rest === 'text' ? { text: rest[0] } : {}),
      ...(command.rest === 'keys' ? { keys: rest } : {}),
      ...(values.wait ? { wait: true } : {}),
      ...(values.force ? { force: true } : {}),
    }
    const runtime = runtimeOf(values.runtime)
    const reply = await automationRequest(request, runtime)
    printResult(request.action, reply, !!values.json || !process.stdout.isTTY)
    // The id alone goes to standard output, for a script to keep; how to keep it, to a person.
    if (action === 'start')
      process.stderr.write(
        `canvas: later commands need this session: --session ${String(reply.session)}, or ${sessionVariable}=${String(reply.session)} in the environment or in a .env here or above\n`,
      )
    return 0
  } catch (error) {
    if (error instanceof UsageError) {
      process.stderr.write(`${automationHelp}canvas automation: error: ${error.message}\n`)
      return 2
    }
    process.stderr.write(
      `canvas: ${error instanceof CanvasError ? error.message : 'automation request failed'}\n`,
    )
    return 1
  }
}

async function main(argv: string[]): Promise<number> {
  const [major, minor, patch] = process.versions.node.split(/[.-]/).map(Number)
  if (major < 26 || (major === 26 && (minor < 15 || (minor === 15 && patch < 1)))) {
    process.stderr.write('Canvas requires Node.js 26.15.1 or newer.\n')
    return 1
  }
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
  if (command === 'connect') {
    try {
      return await connectCommand(args)
    } catch (error) {
      if (error instanceof UsageError) {
        process.stderr.write(`canvas connect: error: ${error.message}\n`)
        return 2
      }
      process.stderr.write(
        `canvas: ${error instanceof CanvasError ? error.message : 'connect failed'}\n`,
      )
      return 1
    }
  }
  if (command === 'assets') return assetsCommand(args)
  if (command === 'automation') return automationCommand(args)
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
