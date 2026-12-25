import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as tick } from 'node:timers/promises'
import { Reread } from './reread.ts'

function fixture(t: test.TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let now = 0
  t.mock.method(performance, 'now', () => now)
  const reads: number[] = []
  const reread = new Reread(
    async () => void reads.push(now),
    () => {},
  )
  t.after(() => reread[Symbol.dispose]())
  /** Moves the clock and lets the timer and read that fall due run. */
  const advance = async (ms: number) => {
    now += ms
    t.mock.timers.tick(ms)
    await tick()
  }
  return { reads, reread, advance }
}

test('a change is read soon, and changes that keep coming at most once a second', async (t) => {
  const { reads, reread, advance } = fixture(t)
  reread.schedule()
  await advance(99)
  assert.equal(reads.length, 0)
  await advance(1)
  assert.deepEqual(reads, [100], 'a lone change is read after the burst it may start')
  // An agent's spinner retitles its pane ten times a second.
  for (let i = 0; i < 6; i++) {
    reread.schedule()
    await advance(100)
  }
  assert.deepEqual(reads, [100], 'not again within a second of the last read')
  for (let i = 0; i < 5; i++) {
    reread.schedule()
    await advance(100)
  }
  assert.deepEqual(reads, [100, 1100])
})

test('a read asked for now does not wait for the spacing', async (t) => {
  const { reads, reread } = fixture(t)
  await reread.now()
  await reread.now()
  assert.equal(reads.length, 2)
})
