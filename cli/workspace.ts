import { parseArgs } from 'node:util'
import { operations, type Operation } from '../shared/operations.ts'
import { UsageError } from './terminal.ts'

export const workspaceHelp = Object.entries(operations)
  .map(([action, usage]) => '  ' + action.replace('.', ' ') + ' ' + usage)
  .join('\n')

/** Keep session routing separate from the target runtime, even on another machine. */
export function workspaceCommand(argv: string[]) {
  const [group, verb] = argv
  const single = Object.hasOwn(operations, group!)
  const operation = (single ? group : group + '.' + verb) as Operation
  if (!Object.hasOwn(operations, operation)) return
  const usage = operations[operation]
  const targetRequired = /^(CANVAS|TERMINAL|NOTE|RUNTIME)\b/u.test(usage)
  const options = Object.fromEntries(
    [...usage.matchAll(/--([a-z-]+)/gu)].map(([, name]) => [
      name,
      { type: name === 'manage' ? ('boolean' as const) : ('string' as const) },
    ]),
  )
  try {
    const { values, positionals } = parseArgs({
      args: argv.slice(single ? 1 : 2),
      allowPositionals: true,
      options: {
        ...options,
        runtime: { type: 'string' },
        session: { type: 'string' },
        json: { type: 'boolean' },
        ...(operation === 'canvases.show' ? { svg: { type: 'boolean' as const } } : {}),
      },
    })
    const required = usage.replace(/\[[^\]]*\]|\([^)]*\)/gu, '').matchAll(/--([a-z-]+)/gu)
    if (
      positionals.length !== Number(targetRequired) ||
      [...required].some(([, name]) => !Object.hasOwn(values, name!)) ||
      (operation === 'canvases.add' &&
        ['terminal', 'note', 'asset'].filter((name) => Object.hasOwn(values, name)).length !== 1)
    )
      throw new UsageError('Expected ' + operation.replace('.', ' ') + ' ' + usage)
    const { session, runtime, json: _json, ...args } = values as Record<string, string | boolean>
    const svg = args.svg
    delete args.svg
    const input: Record<string, unknown> = { ...args }
    for (const name of [
      'line',
      'section',
      'x',
      'y',
      ...(group === 'composer' ? ['version'] : []),
    ]) {
      if (args[name] === undefined) continue
      const n = Number(args[name])
      if (!Number.isFinite(n)) throw new UsageError('--' + name + ' needs a number')
      input[name] = n
    }
    if (args.nodes !== undefined) input.nodes = JSON.parse(String(args.nodes))
    if (args.checked !== undefined) {
      if (!['true', 'false'].includes(String(args.checked)))
        throw new UsageError('--checked needs true or false')
      input.checked = args.checked === 'true'
    }
    return {
      operation,
      target: positionals[0],
      args: input,
      session: session as string | undefined,
      runtime: runtime as string | undefined,
      svg,
    }
  } catch (error) {
    throw new UsageError((error as Error).message.split('\n')[0]!)
  }
}

interface Card {
  id: string
  type: string
  title?: string
  x: number
  y: number
  width: number
  height: number
}

/** Geometry only. No browser, content capture or external resources. */
export function layoutSvg(reply: Record<string, unknown>) {
  const cards = ((reply.canvas ?? reply) as { nodes: Card[] }).nodes
  if (!Array.isArray(cards)) throw new UsageError('Missing canvas geometry')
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
    const color = c.type === 'terminal' ? '#315473' : c.type === 'note' ? '#64532c' : '#37554b'
    return `<g transform="translate(${Number(c.x)} ${Number(c.y)})"><rect width="${Number(c.width)}" height="${Number(c.height)}" rx="8" fill="${color}" stroke="#ddd"/><text x="12" y="26">${xml(c.type + ' ' + (c.title || c.id))}</text></g>`
  })
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${x - 12} ${y - 12} ${w + 24} ${h + 24}" fill="white" font-family="sans-serif">${blocks.join('')}</svg>\n`
}
