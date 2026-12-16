import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { BuildInfo } from '../shared/build-info.ts'

/** Read once at build time; emitted artifacts need neither Git nor the connection checkout. */
export function readBuildInfo(root = dirname(import.meta.dirname)): BuildInfo {
  const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
    version: string
  }
  const expected = process.env.CANVAS_RELEASE_REVISION
  // An unpacked source archive must never inherit a parent repository's revision.
  const git = (...args: string[]) =>
    execFileSync('git', ['--git-dir=.git', '--work-tree=.', ...args], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
  let revision: string, dirty: boolean
  try {
    revision = git('rev-parse', 'HEAD')
    dirty = !!git('status', '--porcelain')
  } catch (error) {
    if (expected) throw error
    return { version, revision: null, dirty: false }
  }
  if (expected && (dirty || revision !== expected))
    throw new Error(`Release build requires a clean checkout of ${expected}. Check git status.`)
  return { version, revision, dirty }
}

export function serverBuildModule(info: BuildInfo): string {
  return `export const buildInfo = Object.freeze(${JSON.stringify(info)});\n`
}
