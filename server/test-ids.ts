// Test fixtures name the records people name the way the app does: typed ids, so a request that
// validates one accepts it. Node ids, attachment ids and undo tokens stay opaque UUIDs.
import { randomBytes } from 'node:crypto'
import { newId } from '../shared/ids.ts'

export const testCanvasId = () => newId('canvas', randomBytes(12))
export const testConnectionId = () => newId('connection', randomBytes(12))
export const testRuntimeId = () => newId('runtime', randomBytes(12))
export const testAssetId = () => newId('asset', randomBytes(12))
export const testSessionId = () => newId('session', randomBytes(12))
