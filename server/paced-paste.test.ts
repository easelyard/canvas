import assert from 'node:assert/strict'
import { setImmediate as tick } from 'node:timers/promises'
import { test, type TestContext } from 'node:test'
import { PacedPaste, SETTLE_QUIET_MS } from './paced-paste.ts'

function fixture(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const window: { refusal?: 'windowClosed' | 'takenOver' } = {}
  const typed: string[] = []
  const pastes = new PacedPaste({
    write: (data) => typed.push(data.replace(/\x1b\[20[01]~/gu, '|')),
    refusal: () => window.refusal,
  })
  /** The program reads what it was given, and then its screen stays quiet. */
  const settle = async () => {
    pastes.output()
    t.mock.timers.tick(SETTLE_QUIET_MS)
    await tick()
  }
  return { window, typed, pastes, settle }
}
const file = { text: 'a.png', file: true },
  text = { text: 'then', file: false }

test('a paste begins at once, and what comes meanwhile follows the whole of it in turn', async (t) => {
  const { typed, pastes, settle } = fixture(t)
  const first = pastes.paste([file, text])
  pastes.type('k')
  const second = pastes.paste([text])
  assert.deepEqual(typed, ['|a.png|'])
  await settle()
  await Promise.all([first, second])
  assert.deepEqual(typed, ['|a.png|', '|then|', 'k', '|then|'])
  await tick()
  pastes.type('now')
  assert.equal(typed.at(-1), 'now')
})

test('a program that shows nothing holds each file for a while, and a long paste for no more', async (t) => {
  const { typed, pastes } = fixture(t)
  const paste = pastes.paste([...Array(8).fill(file), text])
  const written = []
  for (let second = 0; second <= 10; second++) {
    written.push(typed.length)
    t.mock.timers.tick(1000)
    await tick()
  }
  assert.deepEqual(written, [1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 9])
  await paste
})

test('a window taken over or closed during a paste gets none of the rest', async (t) => {
  for (const refusal of ['takenOver', 'windowClosed'] as const) {
    t.mock.timers.reset()
    const { window, typed, pastes } = fixture(t)
    const failed = assert.rejects(pastes.paste([file, text]), new RegExp(refusal, 'u'))
    pastes.type('k')
    window.refusal = refusal
    // It is told at once, not when the screen would have stayed quiet.
    pastes.output()
    await failed
    await tick()
    assert.deepEqual(typed, ['|a.png|'])
  }
})
