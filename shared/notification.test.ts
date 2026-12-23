import assert from 'node:assert/strict'
import test from 'node:test'
import { notificationKey } from './notification.ts'

const base = { id: 'notice', connectionId: 'connection', runtimeId: 'runtime' }

test('notices about one subject share a key, so a slow stream keeps the newest of each', () => {
  const terminalId = 'cvt_111111111111'
  for (const [notice, key] of [
    [{ kind: 'done', terminalId, paneId: 'pane' }, 'runtime/pane/pane'],
    [{ kind: 'custom', terminalId, paneId: 'other' }, 'runtime/pane/other'],
    [{ kind: 'update', terminalId }, terminalId],
    // A notice Canvas raises is about the thing it names, not about a pane that shows it.
    [{ kind: 'asset', assetId: 'asset', terminalId }, 'asset:asset'],
    [{ kind: 'session', sessionId: 'session', terminalId }, 'session:session'],
    [{ kind: 'failure', terminalId, paneId: 'pane' }, terminalId],
    [{ kind: 'custom' }, 'notice'],
  ] as const)
    assert.equal(notificationKey({ ...base, ...notice }), key)
})
