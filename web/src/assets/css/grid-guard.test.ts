import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// A grid that names its rows but not its columns leaves one implicit, content-sized column: a
// nowrap child then sizes the track, and everything beside it (the site preview's frame) wider
// than its dialog. A rows-only grid must state its column behaviour; an implicit column that may
// be content-sized is the defect.
const connection = fileURLToPath(new URL('../..', import.meta.url))
const relative = (file: string) => path.relative(connection, file).split(path.sep).join('/')

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const file = path.join(dir, name)
    return statSync(file).isDirectory() ? files(file) : /\.(css|vue)$/.test(name) ? [file] : []
  })
}

const columns = /grid-template-columns\s*:|grid-template\s*:|grid-auto-columns\s*:/
const offenders: string[] = []
for (const file of files(connection)) {
  const text = readFileSync(file, 'utf8')
  const styles = file.endsWith('.vue')
    ? [...text.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((match) => match[1]!)
    : [text]
  for (const css of styles) {
    for (const rule of css
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const selector = rule[1]!.trim().split('\n').at(-1)!.trim()
      const body = rule[2]!
      if (!/display\s*:\s*grid\b/.test(body)) continue
      if (!/grid-template-rows\s*:/.test(body)) continue
      if (columns.test(body)) continue
      offenders.push(`${relative(file)} ${selector}`)
    }
  }
}

test('a rows-only grid states its column behaviour', () => {
  assert.deepEqual(
    offenders,
    [],
    'declare grid-template-columns (minmax(0, 1fr) for a single column) so content cannot size the track',
  )
})
