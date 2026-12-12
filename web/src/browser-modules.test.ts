import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// The browser cannot load Node.js built-ins: Vite replaces them with a stub that throws when used,
// so a shared module that imports one breaks only the code path that touches it. Every module the
// web app reaches, its own and the shared ones, stays free of them.
const connection = fileURLToPath(new URL('.', import.meta.url))
const entry = path.join(connection, 'main.ts')

const imports = (code: string) =>
  [
    ...code.matchAll(
      /(?:^|[\s;])(?:import|export)\s[^'"`]*?from\s*['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)|^\s*import\s*['"]([^'"]+)['"]/gmu,
    ),
  ].map((match) => match[1] ?? match[2] ?? match[3]!)

function resolveLocal(from: string, specifier: string) {
  const base = path.resolve(path.dirname(from), specifier.replace(/\?.*$/u, ''))
  for (const candidate of [base, `${base}.ts`, `${base}.vue`, path.join(base, 'index.ts')])
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate
}

test('no module the browser loads imports a Node.js built-in', () => {
  const seen = new Set<string>(),
    offenders: string[] = [],
    pending = [entry]
  while (pending.length) {
    const file = pending.pop()!
    if (seen.has(file) || !/\.(?:ts|vue)$/u.test(file)) continue
    seen.add(file)
    // Type-only imports vanish at build time.
    for (const specifier of imports(
      readFileSync(file, 'utf8').replace(/^\s*import type [^\n]*$/gmu, ''),
    )) {
      if (specifier.startsWith('node:'))
        offenders.push(`${path.relative(connection, file)} imports ${specifier}`)
      else if (specifier.startsWith('.')) {
        const target = resolveLocal(file, specifier)
        if (target) pending.push(target)
      }
    }
  }
  assert(seen.size > 100, 'the walk reaches the app')
  assert(
    [...seen].some((file) => file.includes(`${path.sep}shared${path.sep}`)),
    'and shared code',
  )
  assert.deepEqual(offenders, [])
})
