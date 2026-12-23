import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { test, type TestContext } from 'node:test'
import { effectScope, nextTick, ref } from 'vue'
import type { LiveStreamSummary } from '../../../../shared/live.ts'
import { useLiveStreams } from './live-streams.ts'

/** The picker of one ready server, whose list requests the test answers. */
function picker(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const asked: { prefix: string; reply: PromiseWithResolvers<{ streams: LiveStreamSummary[] }> }[] =
    []
  const server = ref('one')
  const scope = effectScope()
  t.after(() => scope.stop())
  const streams = scope.run(() =>
    useLiveStreams(
      () => server.value,
      (_server, prefix) => {
        const reply = Promise.withResolvers<{ streams: LiveStreamSummary[] }>()
        asked.push({ prefix, reply })
        return reply.promise
      },
      () => false,
    ),
  )!
  return {
    server,
    streams,
    asked,
    async answer(request: number, ...ids: string[]) {
      asked[request]!.reply.resolve({ streams: ids.map((id) => ({ id, url: '', live: false })) })
      await setImmediate()
    },
    ids: () => streams.streams.value.map(({ id }) => id),
    wait: (ms: number) => t.mock.timers.tick(ms),
  }
}

test('typing waits for a pause and lists what was typed last', async (t) => {
  const { streams, asked, answer, ids, wait } = picker(t)
  assert.equal(asked.length, 1)
  await answer(0, 'a', 'b')
  streams.search('a')
  wait(200)
  streams.search('ab')
  wait(200)
  assert.equal(asked.length, 1)
  wait(50)
  assert.deepEqual(
    asked.map(({ prefix }) => prefix),
    ['', 'ab'],
  )
  await answer(1, 'ab')
  assert.deepEqual(ids(), ['ab'])
  assert.equal(streams.searching.value, false)
})

test('an answer for another server or an earlier search is dropped', async (t) => {
  const { server, answer, ids } = picker(t)
  server.value = 'two'
  await nextTick()
  await answer(1, 'second')
  await answer(0, 'first')
  assert.deepEqual(ids(), ['second'])
})

test('a failed list is asked again at once', async (t) => {
  const { streams, asked, answer, ids } = picker(t)
  asked[0]!.reply.reject(new Error('down'))
  await setImmediate()
  assert.equal(streams.failed.value, true)
  void streams.load()
  assert.equal(asked.length, 2)
  assert.equal(streams.failed.value, false)
  await answer(1, 'a')
  assert.deepEqual(ids(), ['a'])
})
