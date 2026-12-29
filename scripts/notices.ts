// Builds THIRD-PARTY-NOTICES.txt for Canvas's bundled CLI and web frontend from the exact
// bundler input graphs (esbuild metafile / Vite moduleIds), plus non-npm embedded assets.
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

const root = dirname(import.meta.dirname)
const SEP = '='.repeat(80)
const LICENSE_FILES = ['LICENSE', 'LICENSE.md', 'LICENSE.txt', 'LICENSE-MIT', 'LICENCE']
const EXTRA_FILES = ['NOTICE', 'NOTICE.md', 'NOTICE.txt', 'THIRD-PARTY-NOTICES.txt']

const GHOSTTY_MIT = `MIT License

Copyright (c) 2024 Mitchell Hashimoto

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`

function packageDirFromModule(id: string): string | undefined {
  const normalized = id.replace(/\\/g, '/').split('?')[0] ?? ''
  const idx = normalized.lastIndexOf('node_modules/')
  if (idx < 0) return undefined
  const rest = normalized.slice(idx + 'node_modules/'.length)
  const match = /^(@[^/]+\/[^/]+|[^/]+)(?:\/|$)/.exec(rest)
  if (!match) return undefined
  const base = idx === 0 ? root : normalized.slice(0, idx)
  return resolve(base, 'node_modules', match[1]!)
}

function readPackageNotice(dir: string): { key: string; body: string } | undefined {
  const pkgPath = join(dir, 'package.json')
  if (!existsSync(pkgPath)) return undefined
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as {
    name?: string
    version?: string
    license?: string | { type?: string }
  }
  if (!pkg.name) return undefined
  const parts: string[] = []
  for (const name of LICENSE_FILES) {
    const p = join(dir, name)
    if (existsSync(p)) {
      parts.push(readFileSync(p, 'utf8').trim())
      break
    }
  }
  for (const name of EXTRA_FILES) {
    const p = join(dir, name)
    if (existsSync(p)) parts.push(readFileSync(p, 'utf8').trim())
  }
  if (!parts.length) {
    const spdx = typeof pkg.license === 'string' ? pkg.license : pkg.license?.type
    if (!spdx) return undefined
    parts.push(`License: ${spdx}`)
  }
  const key = pkg.version ? `${pkg.name}@${pkg.version}` : pkg.name
  return { key, body: parts.join('\n\n') }
}

function ghosttySection(): { key: string; body: string } {
  const buildSh = readFileSync(join(root, 'wasm/ghostty/build.sh'), 'utf8')
  const tag = /^ghostty_tag=(.+)$/m.exec(buildSh)?.[1]?.trim() ?? 'vt-1.1.0'
  return { key: `libghostty-vt (${tag})`, body: GHOSTTY_MIT }
}

function fontSections(): Array<{ key: string; body: string }> {
  const ofl = readFileSync(join(root, 'web/src/assets/fonts/OFL.txt'), 'utf8').trim()
  return [
    {
      key: 'Maple Mono NF CN 7.9 (https://github.com/subframe7536/maple-font)',
      body: `Copyright 2024 The Maple Mono Project Authors\n\n${ofl}`,
    },
    {
      key: 'Cascadia Code PL 2407.24 (https://github.com/microsoft/cascadia-code)',
      body: `Copyright (c) Microsoft Corporation\n\n${ofl}`,
    },
  ]
}

export function collectNotices(
  moduleIds: Iterable<string>,
  options: { ghostty?: boolean; fonts?: boolean },
): string {
  const entries = new Map<string, string>()
  const seenDirs = new Set<string>()
  for (const id of moduleIds) {
    const dir = packageDirFromModule(id)
    if (!dir || seenDirs.has(dir)) continue
    seenDirs.add(dir)
    const notice = readPackageNotice(dir)
    if (notice && !entries.has(notice.key)) entries.set(notice.key, notice.body)
  }
  if (options.ghostty) {
    const g = ghosttySection()
    entries.set(g.key, g.body)
  }
  if (options.fonts) {
    for (const f of fontSections()) entries.set(f.key, f.body)
  }
  const sections = [...entries.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, body]) => `${SEP}\n${key}\n${SEP}\n\n${body}`)
  return (
    'Third-party notices for bundled components in @easelyard/canvas.\n' +
    'The project root LICENSE applies strictly to @easelyard/canvas source code.\n\n' +
    sections.join('\n\n') +
    '\n'
  )
}
