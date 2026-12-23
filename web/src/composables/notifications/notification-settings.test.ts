import assert from 'node:assert/strict'
import test from 'node:test'

test('a bell rings once at a time, also after sound was off during one', async (t) => {
  let now = 1000,
    sounds = 0
  t.mock.method(performance, 'now', () => now)
  const node = { connect() {}, disconnect() {}, stop() {}, start: () => void sounds++ }
  const parameter = { setValueAtTime() {}, linearRampToValueAtTime() {} }
  const globals = globalThis as { AudioContext?: unknown }
  const original = globals.AudioContext
  t.after(() => (globals.AudioContext = original))
  // A closed context ends no tone, as in a browser.
  globals.AudioContext = class {
    state = 'running'
    currentTime = 0
    destination = {}
    close = async () => {}
    createOscillator = () => ({ ...node, frequency: parameter })
    createGain = () => ({ ...node, gain: parameter })
  }
  const { playBellSound, setNotificationSound } = await import('./notification-settings.ts')

  await setNotificationSound(true)
  playBellSound()
  playBellSound()
  assert.equal(sounds, 1, 'a burst of bells is one sound')

  await setNotificationSound(false)
  await setNotificationSound(true)
  now += 1000
  playBellSound()
  assert.equal(sounds, 2)
})
