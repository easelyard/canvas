// Release notes from commit trailers. A commit with `Changelog: brief|full` contributes an entry
// built from its own message; `replaces <hash>...` also drops the entries of earlier commits.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const TRAILER = /^([A-Za-z0-9-]+):(?:[ \t]+(.*))?$/u
const SUBJECT = /^([a-z]+)(?:\([^)]*\))?!?: (.*)$/u
const VALUE = /^(brief|full)(?: replaces ((?:[0-9a-f]{7,40})(?: [0-9a-f]{7,40})*))?$/u
const TAG =
  /^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/u

export interface Commit {
  hash: string
  message: string
}

interface Changelog {
  mode: 'brief' | 'full'
  replaces: string[]
}

interface Entry {
  hash: string
  title: string
  body?: string
  section: 'Added' | 'Changed' | 'Fixed'
}

/** The commits of a `git log` run with `--format=%x1e%H%x00%B`. */
export function parseLog(output: string): Commit[] {
  return output
    .split('\x1e')
    .filter((record) => record.trim())
    .map((record) => {
      const [hash, ...message] = record.split('\x00')
      return { hash: hash!.trim(), message: message.join('\x00') }
    })
}

interface Parsed {
  subject: string
  body: string
  trailers: [string, string][]
}

/** A commit message split into its subject, body and the trailers of its last paragraph. */
export function splitMessage(message: string): Parsed {
  const lines = message.replace(/\r\n/gu, '\n').trimEnd().split('\n')
  const subject = lines[0] ?? ''
  const rest = lines.slice(1)
  while (rest.length && !rest.at(-1)!.trim()) rest.pop()
  let start = rest.length
  while (start > 0 && rest[start - 1]!.trim()) start--
  const block = rest.slice(start)
  const isTrailerBlock =
    block.length > 0 &&
    TRAILER.test(block[0]!) &&
    block.every((line) => TRAILER.test(line) || /^[ \t]/u.test(line))
  if (!isTrailerBlock) return { subject, body: rest.join('\n').trim(), trailers: [] }
  const trailers: [string, string][] = []
  for (const line of block) {
    const match = TRAILER.exec(line)
    if (match) trailers.push([match[1]!, (match[2] ?? '').trim()])
    else if (trailers.length) trailers.at(-1)![1] += '\n' + line.trim()
  }
  return { subject, body: rest.slice(0, start).join('\n').trim(), trailers }
}

function capitalize(text: string) {
  return text.replace(/^[a-z]/u, (letter) => letter.toUpperCase())
}

function changelogOf(commit: Commit, problem: (text: string) => void): Changelog | undefined {
  const { subject, trailers } = splitMessage(commit.message)
  const named = trailers.filter(([key]) => key.toLowerCase() === 'changelog')
  if (!named.length) return undefined
  if (named.length > 1) {
    problem('more than one Changelog trailer')
    return undefined
  }
  const value = named[0]![1]
  const match = VALUE.exec(value)
  if (!match) {
    problem(`Changelog: ${value} is not brief|full [replaces <hash>...]`)
    return undefined
  }
  if (!SUBJECT.test(subject)) problem('subject must start with a conventional type')
  return { mode: match[1] as 'brief' | 'full', replaces: match[2]?.split(' ') ?? [] }
}

/** The Markdown release notes for `commits`, oldest first. */
export function buildNotes(
  commits: Commit[],
  options: { previous?: string; tag?: string; repository?: string } = {},
): string {
  const problems: string[] = []
  const parsed = commits.map((commit) => {
    const problem = (text: string) => problems.push(`${commit.hash.slice(0, 7)}: ${text}`)
    const changelog = changelogOf(commit, problem)
    return { commit, changelog }
  })
  const entries = new Map<string, Entry>()
  parsed.forEach(({ commit, changelog }, index) => {
    const problem = (text: string) => problems.push(`${commit.hash.slice(0, 7)}: ${text}`)
    const message = splitMessage(commit.message)
    for (const hash of changelog?.replaces ?? []) {
      const prefix = hash.toLowerCase()
      const earlier = commits
        .slice(0, index)
        .filter((other) => other.hash.toLowerCase().startsWith(prefix))
      if (earlier.length !== 1)
        problem(
          `replaces ${hash}: ${earlier.length ? 'ambiguous' : 'no earlier commit in this range'}`,
        )
      else entries.delete(earlier[0]!.hash.toLowerCase())
    }
    if (!changelog) return
    const subject = SUBJECT.exec(message.subject)
    if (!subject) return
    const section = subject[1] === 'feat' ? 'Added' : subject[1] === 'fix' ? 'Fixed' : 'Changed'
    entries.set(commit.hash.toLowerCase(), {
      hash: commit.hash,
      title: capitalize(subject[2]!.trim()),
      body: changelog.mode === 'full' && message.body ? message.body : undefined,
      section,
    })
  })
  if (problems.length) throw new Error(problems.join('\n'))
  const kept = parsed
    .map(({ commit }) => entries.get(commit.hash.toLowerCase()))
    .filter((entry): entry is Entry => !!entry)
  if (!kept.length) return 'No user-facing changes.\n'
  const parts: string[] = []
  for (const section of ['Added', 'Changed', 'Fixed'] as const) {
    const items = kept.filter((entry) => entry.section === section)
    if (!items.length) continue
    parts.push(`## ${section}`, '')
    for (const item of items) {
      parts.push(`- ${item.title}`)
      if (item.body)
        for (const paragraph of item.body.split(/\n\s*\n/))
          parts.push('', ...paragraph.split('\n').map((line) => '  ' + line))
    }
    parts.push('')
  }
  if (options.previous && options.tag && options.repository)
    parts.push(
      `**Full Changelog**: ${options.repository}/compare/${options.previous}...${options.tag}`,
    )
  return parts.join('\n').trim() + '\n'
}

function git(args: string[]): string {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

function repository(): string | undefined {
  const url: string = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).repository.url
  return url.replace(/^git\+/u, '').replace(/\.git$/u, '')
}

function previousTag(to: string): string | undefined {
  try {
    return git(['describe', '--tags', '--abbrev=0', '--match', 'v[0-9]*', `${to}^`]).trim()
  } catch {
    return undefined
  }
}

function parseTag(tag: string) {
  const match = TAG.exec(tag)
  if (!match) throw new Error(`${tag} is not a release tag vX.Y.Z[-prerelease]`)
  return { major: Number(match[1]), prerelease: match[4] }
}

/** Whether a release tag is a GitHub pre-release: before 1.0.0, or with a semver pre-release part. */
export function isPrerelease(tag: string): boolean {
  const { major, prerelease } = parseTag(tag)
  return major === 0 || prerelease !== undefined
}

/** The npm distribution tag: semver pre-release parts go to `next`, other versions to `latest`. */
export function distTag(tag: string): 'next' | 'latest' {
  return parseTag(tag).prerelease === undefined ? 'latest' : 'next'
}

async function main() {
  const args = process.argv.slice(2)
  const option = (name: string) => {
    const at = args.indexOf(name)
    return at >= 0 ? args[at + 1] : undefined
  }
  const to = option('--to') ?? 'HEAD'
  const from = option('--from') ?? previousTag(to)
  try {
    if (args.includes('--prerelease')) {
      console.log(String(isPrerelease(option('--prerelease') ?? '')))
      return
    }
    if (args.includes('--dist-tag')) {
      console.log(distTag(option('--dist-tag') ?? ''))
      return
    }
    const log = git(['log', '--reverse', '--format=%x1e%H%x00%B', from ? `${from}..${to}` : to])
    const commits = parseLog(log)
    if (args.includes('--check')) {
      buildNotes(commits)
      return
    }
    const notes = buildNotes(commits, { previous: from, tag: to, repository: repository() })
    const output = option('--output')
    if (output) await writeFile(output, notes)
    else process.stdout.write(notes)
  } catch (error) {
    console.error((error as Error).message)
    process.exitCode = 1
  }
}

if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) await main()
