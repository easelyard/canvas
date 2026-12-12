import { test } from 'node:test'
import assert from 'node:assert/strict'
import { effectScope, ref } from 'vue'
import { useHeld } from './held.ts'

test('a held state lasts its minimum time and no longer than its connection after that', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let now = 1000
  t.mock.method(performance, 'now', () => now)
  const connection = ref(false)
  const scope = effectScope()
  const held = scope.run(() => useHeld(() => connection.value, 240))!
  t.after(() => scope.stop())

  connection.value = true
  assert.equal(held.value, true)
  now += 20
  connection.value = false
  t.mock.timers.tick(219)
  assert.equal(held.value, true)
  t.mock.timers.tick(1)
  assert.equal(held.value, false)

  // A state that returns in the meantime is one cover, measured from its start.
  connection.value = true
  now += 100
  connection.value = false
  connection.value = true
  now += 400
  connection.value = false
  t.mock.timers.tick(0)
  assert.equal(held.value, false)
})
