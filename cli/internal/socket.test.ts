import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import type WebSocket from 'ws'
import { handshake, Refused } from './socket.ts'

class FakeSocket extends EventEmitter {
  terminate() {}
}

test('a refused connection ends the launcher; a timed-out sign-in is retried', async () => {
  const config = { token: 'token' } as never
  const refused = new FakeSocket()
  const ended = handshake(refused as unknown as WebSocket, config, 'foreground')
  refused.emit('close', 1008, Buffer.from('Connection token rejected'))
  await assert.rejects(ended, Refused)

  const slow = new FakeSocket()
  const retried = handshake(slow as unknown as WebSocket, config, 'foreground')
  slow.emit('close', 1013, Buffer.from('Sign-in timed out'))
  await assert.rejects(
    retried,
    (error: Error) => !(error instanceof Refused) && /closed \(1013\)/.test(error.message),
  )
})
