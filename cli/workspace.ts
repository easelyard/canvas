import { InvalidArgumentError, Option, type Command } from '@commander-js/extra-typings'
import type { Operation } from '../shared/operations.ts'
import {
  automationRequest,
  upload,
  printResult,
  sessionVariable,
  type AutomationRequest,
} from './automation.ts'
import {
  count,
  nonnegative,
  index,
  number,
  positive,
  requiredSession,
  fromTerminal,
  routed,
} from './options.ts'
import { UsageError } from './errors.ts'
import type { OriginOptions } from './terminal.ts'

interface Route extends OriginOptions {
  session?: string
  json?: boolean
}

async function terminal({ originRuntime, session, json, ...request }: AutomationRequest & Route) {
  const reply = await automationRequest(
    { ...request, session: requiredSession(session) },
    { originRuntime },
  )
  printResult(request.action, reply, !!json || !process.stdout.isTTY)
}

async function workspace(
  operation: Operation,
  { originRuntime, session, json: _json, svg, ...args }: Route & Record<string, unknown>,
  target?: string,
) {
  const reply = await automationRequest(
    {
      action: 'workspace',
      operation,
      target,
      args,
      session: requiredSession(session),
    },
    { originRuntime },
  )
  if (svg) process.stdout.write(layoutSvg(reply))
  else printResult('workspace', reply, true)
}

function checked(value: string) {
  if (value !== 'true' && value !== 'false')
    throw new InvalidArgumentError('Expected true or false.')
  return value === 'true'
}

function cards(value: string): unknown[] {
  try {
    const result: unknown = JSON.parse(value)
    if (Array.isArray(result)) return result
  } catch {
    // Report only the expected shape, never the contents.
  }
  throw new InvalidArgumentError('Expected a JSON array of card positions and sizes.')
}

const manage = () => new Option('--manage', 'request management rights in this session')
const json = () => new Option('--json', 'print JSON (default when piped)')
const timeout = () =>
  new Option('--timeout <seconds>', 'time to wait in seconds').argParser(nonnegative)

function registerSessionCommands(group: Command) {
  fromTerminal(group.command('start'))
    .description('Start a session and print its ID')
    .option('--name <name>', 'session name')
    .action(async ({ name, ...origin }) => {
      const reply = await automationRequest({ action: 'start', name }, origin)
      printResult('start', reply, false)
      console.error(
        `canvas: session ${String(reply.session)}; use --session ${String(reply.session)} or ${sessionVariable}=${String(reply.session)}`,
      )
    })
  fromTerminal(group.command('upload <files...>'))
    .description('Send files to the controller inbox from a controlled terminal')
    .option('--json', 'print the received paths as JSON')
    .action((files, opts) => upload(files, opts))
  routed(group.command('end'))
    .description('End the session and release all control')
    .action((opts) => terminal({ action: 'end', ...opts }))
  routed(group.command('status'))
    .description('Show preset, grants and active takeovers')
    .addOption(json())
    .action((opts) => terminal({ action: 'status', ...opts }))
  routed(group.command('capabilities'))
    .description('Show supported operations and current permissions')
    .action((opts) => workspace('capabilities', opts))
  routed(group.command('topology'))
    .description('List connections, runtimes, spaces and terminals')
    .action((opts) => workspace('topology', opts))
  routed(group.command('presence'))
    .description('Show visible device views')
    .action((opts) => workspace('presence', opts))

  const devices = group.command('devices').description('Inspect retained device activity')
  routed(devices.command('ls'))
    .description('List devices and recent activity summaries')
    .action((opts) => workspace('devices.ls', opts))
  routed(devices.command('show <device>'))
    .description('Show recent activity windows for a device ID')
    .action((id, opts) => workspace('devices.show', opts, id))
  routed(devices.command('history <device>'))
    .description('List interactions from newest to oldest')
    .option('--before <id>', 'continue with the next cursor', index)
    .option('--limit <n>', 'page size, 1–200', index)
    .action((id, opts) => workspace('devices.history', opts, id))
}

function registerTerminalCommands(group: Command) {
  const terminals = group.command('terminals').description('Inspect and control terminals')
  routed(terminals.command('ls'))
    .description('List terminals with their IDs, access and status')
    .addOption(json())
    .action((opts) => terminal({ action: 'ls', ...opts }))
  routed(terminals.command('read <terminal>'))
    .description('Read the screen and optional history')
    .option('--lines <n>', 'history lines above the screen', count)
    .action((target, opts) => terminal({ action: 'read', target, ...opts }))
  routed(terminals.command('take <terminal>'))
    .description('Take exclusive control before typing')
    .action((target, opts) => terminal({ action: 'take', target, ...opts }))
  routed(terminals.command('release <terminal>'))
    .description('Give the terminal back')
    .addOption(json())
    .action((target, opts) => terminal({ action: 'release', target, ...opts }))
  routed(terminals.command('upload <terminal> <files...>'))
    .description(
      'Send files to a terminal you control on another connection and print its inbox paths',
    )
    .option('--json', 'print the received paths as JSON')
    .action((target, files, opts) =>
      upload(files, opts, { target, session: requiredSession(opts.session) }),
    )
  routed(terminals.command('send <terminal> <text>'))
    .description('Type text and press Enter in a terminal you control')
    .option('--wait', 'wait for a reported status change or program exit')
    .option('--force', 'type even if the program is blocked')
    .addOption(timeout())
    .addOption(json())
    .action((target, text, opts) => terminal({ action: 'send', target, text, ...opts }))
  routed(terminals.command('keys <terminal> <keys...>'))
    .description('Press keys such as enter, esc, tab or ctrl+c')
    .addOption(json())
    .action((target, keys, opts) => terminal({ action: 'keys', target, keys, ...opts }))
  routed(terminals.command('interrupt <terminal>'))
    .description('Press the stop key and report the outcome')
    .addOption(timeout())
    .addOption(json())
    .action((target, opts) => terminal({ action: 'interrupt', target, ...opts }))
  routed(terminals.command('wait <terminal>'))
    .description('Wait for a status change, matching output or a quiet screen')
    .option('--output <text>', 'match text anywhere on the screen, including existing output')
    .addOption(
      new Option('--quiet <seconds>', 'wait for an unchanged screen')
        .argParser(positive)
        .conflicts('output'),
    )
    .addOption(timeout())
    .addOption(json())
    .action((target, opts) => terminal({ action: 'wait', target, ...opts }))
  routed(terminals.command('create'))
    .description('Create a terminal in a space or start a new space')
    .addOption(
      new Option('--alongside <terminal>', 'use this terminal’s space').conflicts([
        'runtime',
        'newSpace',
      ]),
    )
    .option('--runtime <runtime>', 'runtime ID from topology for a new space')
    .option('--new-space <name>', 'create this space on --runtime')
    .option('--name <name>', 'terminal name')
    .addOption(manage())
    .action(({ alongside, runtime, ...opts }) => {
      if (!alongside && !(runtime && opts.newSpace))
        throw new UsageError('use --alongside <terminal> or --runtime <runtime> --new-space <name>')
      return workspace('terminals.create', opts, alongside ?? runtime)
    })
  routed(terminals.command('rename <terminal>'))
    .description('Rename a terminal')
    .requiredOption('--name <name>', 'new name')
    .action((id, opts) => workspace('terminals.rename', opts, id))
  routed(terminals.command('close <terminal>'))
    .description('Close a terminal')
    .action((id, opts) => workspace('terminals.close', opts, id))
}

function registerDocumentCommands(group: Command) {
  const canvases = group.command('canvases').description('Manage canvases and arrange cards')
  routed(canvases.command('ls'))
    .description('List canvases')
    .action((opts) => workspace('canvases.ls', opts))
  routed(canvases.command('show <canvas>'))
    .description('Show canvas geometry')
    .option('--svg', 'render a custom canvas layout as SVG')
    .action((id, opts) => workspace('canvases.show', opts, id))
  routed(canvases.command('create'))
    .description('Create a canvas')
    .requiredOption('--name <name>', 'canvas name')
    .addOption(manage())
    .action((opts) => workspace('canvases.create', opts))
  routed(canvases.command('rename <canvas>'))
    .description('Rename a canvas')
    .requiredOption('--name <name>', 'new name')
    .action((id, opts) => workspace('canvases.rename', opts, id))
  routed(canvases.command('layout <canvas>'))
    .description('Move or resize cards you control (width 240–4000, height 160–3000)')
    .requiredOption('--cards <json>', 'array of changes, e.g. [{"id":"…","x":0,"y":0}]', cards)
    .action((id, opts) => workspace('canvases.layout', opts, id))
  routed(canvases.command('add <canvas> <object>'))
    .description('Place a terminal, note or Asset by ID')
    .option('--x <n>', 'left coordinate', number)
    .option('--y <n>', 'top coordinate', number)
    .action((id, card, opts) => workspace('canvases.add', { ...opts, card }, id))
  routed(canvases.command('remove <canvas> <object>'))
    .description('Remove the card and keep the object')
    .action((id, card, opts) => workspace('canvases.remove', { ...opts, card }, id))

  const notes = group.command('notes').description('Read or edit notes and tasks')
  routed(notes.command('ls'))
    .description('List note IDs and names')
    .action((opts) => workspace('notes.ls', opts))
  routed(notes.command('read <note>'))
    .description('Read a note and its current version')
    .action((id, opts) => workspace('notes.read', opts, id))
  routed(notes.command('create'))
    .description('Create a note')
    .option('--canvas <id>', 'canvas to place the note on')
    .option('--name <name>', 'note name')
    .option('--text <text>', 'note text')
    .addOption(manage())
    .action((opts) => workspace('notes.create', opts))
  routed(notes.command('append <note>'))
    .description('Append a line to a note')
    .requiredOption('--text <text>', 'text to append, e.g. "- [ ] Publish"')
    .action((id, opts) => workspace('notes.append', opts, id))
  routed(notes.command('check <note>'))
    .description('Check or uncheck one task')
    .requiredOption('--line <n>', 'line number (1-based)', index)
    .requiredOption('--checked <boolean>', 'true or false', checked)
    .requiredOption('--version <version>', 'version from notes read')
    .action((id, opts) => workspace('notes.check', opts, id))
  routed(notes.command('edit <note>'))
    .description('Replace one match or rewrite a note you control')
    .option('--find <text>', 'exact text occurring once; omit to rewrite the note')
    .requiredOption('--text <text>', 'replacement')
    .requiredOption('--version <version>', 'version from notes read')
    .action((id, opts) => workspace('notes.edit', opts, id))
  for (const [group, kind] of [
    [notes, 'notes'],
    [canvases, 'canvases'],
  ] as const) {
    routed(group.command('take <id>'))
      .description('Begin an exclusive edit')
      .action((id, opts) => workspace(`${kind}.take`, opts, id))
    routed(group.command('release <id>'))
      .description('Finish editing and keep changes')
      .action((id, opts) => workspace(`${kind}.release`, opts, id))
    routed(group.command('undo <id>'))
      .description('Stop editing and restore the previous state')
      .action((id, opts) => workspace(`${kind}.undo`, opts, id))
  }
}

function registerMediaCommands(group: Command) {
  const composer = group.command('composer').description('Read and edit terminal drafts')
  routed(composer.command('show <terminal>'))
    .description('Read the draft, its ID and version')
    .action((id, opts) => workspace('composer.show', opts, id))
  routed(composer.command('append <terminal>'))
    .description('Append a separate section without sending input')
    .requiredOption('--text <text>', 'text to append')
    .action((id, opts) => workspace('composer.append', opts, id))
  routed(composer.command('set <terminal>'))
    .description('Replace a draft without sending it')
    .requiredOption('--text <text>', 'new draft text')
    .requiredOption('--draft <id>', 'draft ID from composer show')
    .requiredOption('--version <n>', 'version from composer show', count)
    .action((id, opts) => workspace('composer.set', opts, id))
  routed(composer.command('attach <terminal>'))
    .description('Attach a file to a draft with Asset read access')
    .requiredOption('--asset <id>', 'Asset ID')
    .requiredOption('--path <path>', 'file path inside the Asset')
    .requiredOption('--draft <id>', 'draft ID from composer show')
    .requiredOption('--version <n>', 'version from composer show', count)
    .option('--section <n>', 'section number (1-based)', index)
    .action((id, opts) => workspace('composer.attach', opts, id))

  const live = group.command('live').description('Manage live streams')
  routed(live.command('servers'))
    .description('List configured destinations')
    .action((opts) => workspace('live.servers', opts))
  routed(live.command('start <terminal>'))
    .description('Start streaming to a server')
    .requiredOption('--server <id>', 'server ID from live servers')
    .option('--stream <id>', 'stream ID; default creates one')
    .action((id, opts) => workspace('live.start', opts, id))
  routed(live.command('stop <terminal>'))
    .description('Stop streaming')
    .action((id, opts) => workspace('live.stop', opts, id))

  const recording = group.command('recording').description('Manage terminal recordings')
  routed(recording.command('status <terminal>'))
    .description('Show recording and stream state')
    .action((id, opts) => workspace('recording.status', opts, id))
  routed(recording.command('start <terminal>'))
    .description('Start recording')
    .action((id, opts) => workspace('recording.start', opts, id))
  routed(recording.command('stop <terminal>'))
    .description('Stop recording')
    .action((id, opts) => workspace('recording.stop', opts, id))

  const dashcam = group.command('dashcam').description('Keep a rolling recording')
  routed(dashcam.command('start <terminal>'))
    .description('Start the dashcam')
    .action((id, opts) => workspace('dashcam.start', opts, id))
  routed(dashcam.command('save <terminal>'))
    .description('Save a clip')
    .action((id, opts) => workspace('dashcam.save', opts, id))
  routed(dashcam.command('stop <terminal>'))
    .description('Stop the dashcam')
    .action((id, opts) => workspace('dashcam.stop', opts, id))
}

export function registerAutomation(group: Command) {
  group.addHelpText(
    'after',
    `
Run canvas automation start to begin a session. Later commands take --session ID or
${sessionVariable} from the environment or the nearest .env file.
Run canvas skills get automation for workflows.`,
  )
  registerSessionCommands(group)
  registerTerminalCommands(group)
  registerDocumentCommands(group)
  registerMediaCommands(group)
}

interface Card {
  id: string
  kind: string
  name?: string
  x: number
  y: number
  width: number
  height: number
}

/** Geometry only. No browser, content capture or external resources. */
function layoutSvg(reply: Record<string, unknown>) {
  const cards = ((reply.canvas ?? reply) as { cards: Card[] }).cards
  if (!Array.isArray(cards)) throw new UsageError('SVG is available only for custom canvases')
  const x = cards.length ? Math.min(...cards.map((c) => c.x)) : 0
  const y = cards.length ? Math.min(...cards.map((c) => c.y)) : 0
  const w = Math.max(x + 1, ...cards.map((c) => c.x + c.width)) - x
  const h = Math.max(y + 1, ...cards.map((c) => c.y + c.height)) - y
  const xml = (s: string) =>
    s
      .replace(/[\p{Cc}\p{Cf}]/gu, '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
  const blocks = cards.map((c) => {
    const color = c.kind === 'terminal' ? '#315473' : c.kind === 'note' ? '#64532c' : '#37554b'
    return `<g transform="translate(${Number(c.x)} ${Number(c.y)})"><rect width="${Number(c.width)}" height="${Number(c.height)}" rx="8" fill="${color}" stroke="#ddd"/><text x="12" y="26">${xml(c.kind + ' ' + (c.name || c.id))}</text></g>`
  })
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${x - 12} ${y - 12} ${w + 24} ${h + 24}" fill="white" font-family="sans-serif">${blocks.join('')}</svg>\n`
}
