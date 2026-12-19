import assert from 'node:assert/strict'
import test from 'node:test'
import { notificationKey } from './notification.ts'

const base = { id: 'notice', connectionId: 'connection', runtimeId: 'runtime' }

test('a notice is about one subject, so a slow stream keeps the newest of each', () => {
  // A pane's notices replace each other, whatever windows they name.
  assert.equal(
    notificationKey({ ...base, kind: 'done', terminalId: 'cvt_111111111111', paneId: 'pane' }),
    'runtime/pane/pane',
  )
  assert.equal(
    notificationKey({ ...base, kind: 'done', terminalId: 'cvt_111111111111', paneId: 'other' }),
    'runtime/pane/other',
  )
  // One without a pane is about its window.
  assert.equal(
    notificationKey({ ...base, kind: 'update', terminalId: 'cvt_111111111111' }),
    'cvt_111111111111',
  )
  // A notice Canvas raises is about the thing it names, not about a pane that shows it.
  assert.equal(
    notificationKey({ ...base, kind: 'asset', assetId: 'asset', terminalId: 'cvt_111111111111' }),
    'asset:asset',
  )
  assert.equal(
    notificationKey({
      ...base,
      kind: 'session',
      sessionId: 'session',
      terminalId: 'cvt_111111111111',
    }),
    'session:session',
  )
  assert.equal(
    notificationKey({ ...base, kind: 'failure', terminalId: 'cvt_111111111111', paneId: 'pane' }),
    'cvt_111111111111',
  )
  // Nothing else to share it with: the notice stands alone.
  assert.equal(notificationKey({ ...base, kind: 'custom' }), 'notice')
  // A notice that names its subject but not its kind is still about that subject.
  assert.equal(
    notificationKey({ ...base, kind: 'custom', terminalId: 'cvt_111111111111', paneId: 'pane' }),
    'runtime/pane/pane',
  )
})
