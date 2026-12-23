// Test fixtures name the records people name the way the app does: typed ids, so a request that
// validates one accepts it. Attachment ids and undo tokens stay opaque UUIDs.
import { randomBytes } from 'node:crypto'
import { newId } from '../shared/ids.ts'
import type { Store } from './state.ts'

export const testCanvasId = () => newId('canvas', randomBytes(12))
export const testConnectionId = () => newId('connection', randomBytes(12))
export const testRuntimeId = () => newId('runtime', randomBytes(12))
export const testAssetId = () => newId('asset', randomBytes(12))
export const testSessionId = () => newId('session', randomBytes(12))

export const registerTerminal = (
  store: Store,
  runtimeId: string,
  nativeTabId: string,
  nativeSpaceId = 'space',
  name = nativeTabId,
) => store.directory.register(runtimeId, nativeSpaceId, nativeTabId, name)
