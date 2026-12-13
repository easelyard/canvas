import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  connectionAddress,
  runtimeKind,
  runtimeMeta,
  runtimeVersion,
  transportIcon,
  transportLabel,
} from './connection-display.ts'

test('each transport reads by its own glyph and name, as the editor offers them', () => {
  assert.equal(transportIcon('local'), 'i-lucide-server')
  assert.equal(transportIcon('ssh'), 'i-lucide-globe')
  assert.equal(transportIcon('connect'), 'i-lucide-radio')
  assert.equal(transportLabel('local'), 'Local')
  assert.equal(transportLabel('ssh'), 'Remote SSH')
  assert.equal(transportLabel('connect'), 'Canvas Connect')
})

test('an address is the SSH target without its scheme, or the transport itself', () => {
  assert.equal(connectionAddress({ transport: 'local' }), 'Local')
  assert.equal(connectionAddress({ transport: 'connect' }), 'Canvas Connect')
  assert.equal(
    connectionAddress({ transport: 'ssh', target: 'ssh://user@host:22' }),
    'user@host:22',
  )
  assert.equal(connectionAddress({ transport: 'ssh', target: 'user@host' }), 'user@host')
  assert.equal(connectionAddress({ transport: 'ssh', target: ' ssh://user@host ' }), 'user@host')
  assert.equal(connectionAddress({ transport: 'ssh' }), 'Remote SSH')
  assert.equal(connectionAddress({ transport: 'ssh', target: '   ' }), 'Remote SSH')
})

test('a runtime names its kind, then only the session and socket it has', () => {
  assert.equal(runtimeKind('hc'), 'herdr-core')
  assert.equal(runtimeKind('herdr'), 'herdr')
  assert.equal(runtimeMeta({ runtime: 'hc' }), 'herdr-core')
  assert.equal(runtimeMeta({ runtime: 'hc', herdrSession: 'main' }), 'herdr-core · Session main')
  assert.equal(
    runtimeMeta({ runtime: 'herdr', herdrSocket: '/run/core.sock' }),
    'herdr · Socket path /run/core.sock',
  )
  assert.equal(
    runtimeMeta({ runtime: 'herdr', herdrSession: ' main ', herdrSocket: ' /run/herdr.sock ' }),
    'herdr · Session main · Socket path /run/herdr.sock',
  )
  assert.equal(runtimeMeta({ runtime: 'hc', herdrSession: '   ', herdrSocket: '' }), 'herdr-core')
})

test('a version is the reported text, or a dash the row titles as missing', () => {
  assert.equal(runtimeVersion('0.9.5'), '0.9.5')
  assert.equal(runtimeVersion(' 0.9.5 '), '0.9.5')
  assert.equal(runtimeVersion(undefined), '—')
  assert.equal(runtimeVersion(''), '—')
  assert.equal(runtimeVersion('   '), '—')
})
