// Run through node - on both Unix and Windows. Keep this file ASCII for Windows PowerShell.
const { hash: digest } = require('node:crypto')
const { lstat, mkdir, mkdtemp, rm, writeFile } = require('node:fs/promises')
const { homedir } = require('node:os')
const { join } = require('node:path')
const { pathToFileURL } = require('node:url')

function requireNode() {
  const [major, minor, patch] = process.versions.node.split(/[.-]/).map(Number)
  if (major < 26 || (major === 26 && (minor < 15 || (minor === 15 && patch < 1))))
    throw new Error('Canvas requires Node.js 26.15.1 or newer.')
}

function pairBase() {
  // An explicit instance always means install only, even in a shell with a stale variable.
  if (process.argv[2]) delete process.env.CANVAS_PAIR_URL
  const base = URL.parse(process.argv[2] || process.env.CANVAS_PAIR_URL)
  if (!base || base.username || base.password || base.search) throw new Error('Invalid Canvas URL')
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname)
  if (base.protocol !== 'https:' && !(local && base.protocol === 'http:'))
    throw new Error('Use HTTPS to install Canvas from a remote machine')
  return base
}

async function downloadCli(base) {
  const response = await fetch(new URL('api/cli/canvas.mjs', base), { redirect: 'error' })
  if (!response.ok) throw new Error(`CLI download failed (HTTP ${response.status})`)
  const hash = response.headers.get('x-canvas-sha256')
  const bytes = await response.bytes()
  if (digest('sha256', bytes) !== hash) throw new Error('Canvas CLI checksum mismatch')
  return { bytes, hash }
}

async function cliRoot() {
  const root = join(homedir(), '.local/share/canvas/cli')
  await mkdir(root, { recursive: true, mode: 0o700 })
  const info = await lstat(root)
  if (!info.isDirectory() || (process.getuid && (info.uid !== process.getuid() || info.mode & 2)))
    throw new Error('Canvas CLI path is unsafe')
  return root
}

async function install() {
  requireNode()
  const base = pairBase()
  // Resolve under the instance prefix, without sending the pairing fragment.
  base.pathname = base.pathname.replace(/\/+$/, '') + '/'
  const { bytes, hash } = await downloadCli(base)
  const root = await cliRoot()
  const incoming = await mkdtemp(join(root, '.incoming.'))
  try {
    const file = join(incoming, 'canvas.mjs')
    await writeFile(file, bytes, { mode: 0o600, flag: 'wx' })
    process.argv = [process.execPath, file, 'internal', 'bootstrap', hash]
    await import(pathToFileURL(file).href)
  } finally {
    await rm(incoming, { recursive: true, force: true })
  }
}

install().catch((error) => {
  console.error('canvas:', error.message)
  process.exitCode = 1
})
