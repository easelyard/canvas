import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { TerminalReconnect, terminalInputHasFocus } from './terminal-reconnect.ts'

test('reconnect focus requires the exact connected input in the foreground document', () => {
  const page = { hidden: false, focused: true, activeElement: null as unknown }
  const document = Object.assign(page, { hasFocus: () => page.focused })
  const element = { isConnected: true, ownerDocument: document }
  const input = element as unknown as HTMLElement
  assert.equal(terminalInputHasFocus(), false)
  assert.equal(terminalInputHasFocus(input), false)
  page.activeElement = { ...element }
  assert.equal(terminalInputHasFocus(input), false, 'another input has the focus')
  page.activeElement = input
  assert.equal(terminalInputHasFocus(input), true)
  page.hidden = true
  assert.equal(terminalInputHasFocus(input), false)
  page.hidden = false
  page.focused = false
  assert.equal(terminalInputHasFocus(input), false, 'a background window keeps its activeElement')
  page.focused = true
  element.isConnected = false
  assert.equal(terminalInputHasFocus(input), false)
})

function fixture(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let active = true
  const attempts: boolean[] = [],
    waiting: number[] = []
  let exhausted = 0,
    timeouts = 0
  const control = new TerminalReconnect({
    active: () => active,
    connect: (probe) => attempts.push(probe),
    waiting: (count) => waiting.push(count),
    failed: () => exhausted++,
    timeout: () => {
      timeouts++
      control.lost()
    },
  })
  t.after(() => control.pause())
  return {
    control,
    attempts,
    waiting,
    exhausted: () => exhausted,
    timeouts: () => timeouts,
    setActive: (value: boolean) => {
      active = value
    },
    detach: () => {
      active = false
      control.pause()
    },
    attach: () => {
      active = true
      control.foreground()
    },
  }
}

test('the first connection retries three times before the budget is spent', (t) => {
  const f = fixture(t)
  f.control.resume()
  assert.deepEqual(f.attempts, [false])
  assert.deepEqual(f.waiting, [0])
  assert.equal(f.control.current, 'reconnecting')
  for (const [index, delay] of [500, 1500, 3000].entries()) {
    f.control.lost()
    assert.equal(f.waiting.at(-1), index + 1)
    t.mock.timers.tick(delay - 1)
    assert.equal(f.attempts.length, index + 1)
    t.mock.timers.tick(1)
    assert.equal(f.attempts.length, index + 2)
    assert.equal(f.attempts.at(-1), true)
  }
  f.control.lost()
  assert.equal(f.exhausted(), 1)
  assert.equal(f.control.current, 'disconnected')
  t.mock.timers.tick(60_000)
  assert.equal(f.attempts.length, 4)
  assert.equal(f.waiting.length, 4)
})

test('a lost connection keeps the last frame for a second, then reconnects visibly', (t) => {
  const f = fixture(t)
  f.control.resume()
  f.control.connected()
  assert.equal(f.control.current, 'connected')
  f.control.lost()
  assert.equal(f.control.current, 'grace')
  t.mock.timers.tick(999)
  assert.equal(f.waiting.length, 1, 'the grace period shows nothing')
  assert.equal(f.attempts.length, 1)
  t.mock.timers.tick(1)
  assert.equal(f.control.current, 'reconnecting')
  assert.equal(f.waiting.at(-1), 1)
  assert.equal(f.attempts.length, 2)
})

test('a link restored during the grace period returns silently from it', (t) => {
  const f = fixture(t)
  f.control.resume()
  f.control.connected()
  f.control.lost()
  t.mock.timers.tick(500)
  f.control.connected()
  assert.equal(f.control.current, 'connected')
  t.mock.timers.tick(60_000)
  assert.equal(f.attempts.length, 1)
  assert.equal(f.waiting.length, 1)
})

test('the reconnect after grace stops after three visible attempts', (t) => {
  const f = fixture(t)
  f.control.resume()
  f.control.connected()
  t.mock.timers.tick(5000)
  f.control.lost()
  t.mock.timers.tick(1000)
  assert.equal(f.waiting.at(-1), 1)
  f.control.lost()
  assert.equal(f.waiting.at(-1), 2)
  t.mock.timers.tick(1500)
  f.control.lost()
  assert.equal(f.waiting.at(-1), 3)
  t.mock.timers.tick(3000)
  f.control.lost()
  assert.equal(f.control.current, 'disconnected')
  assert.equal(f.exhausted(), 1)
  t.mock.timers.tick(60_000)
  assert.equal(f.attempts.length, 4, 'the initial attempt and three visible attempts')
})

test('from disconnected only a person or a fresh signal tries again', (t) => {
  const f = fixture(t)
  f.control.resume()
  for (const delay of [500, 1500, 3000]) {
    f.control.lost()
    t.mock.timers.tick(delay)
  }
  f.control.lost()
  assert.equal(f.exhausted(), 1)
  t.mock.timers.tick(60_000)
  const count = f.attempts.length
  assert.equal(count, 4)
  f.control.resume()
  t.mock.timers.tick(60_000)
  assert.equal(f.attempts.length, count, 'remounting cannot reset the spent budget')
})

test('a fresh signal makes one silent attempt that never shows reconnecting', (t) => {
  const f = fixture(t)
  f.control.resume()
  for (const delay of [500, 1500, 3000]) {
    f.control.lost()
    t.mock.timers.tick(delay)
  }
  f.control.lost()
  const waiting = f.waiting.length
  f.control.signal()
  assert.equal(f.attempts.length, 5)
  assert.equal(f.waiting.length, waiting, 'a silent attempt announces nothing')
  assert.equal(f.control.current, 'disconnected')
  f.control.signal()
  assert.equal(f.attempts.length, 5, 'a signal during the silent attempt is ignored')
  f.control.lost()
  assert.equal(f.exhausted(), 2, 'a failed silent attempt stays disconnected')
  assert.equal(f.waiting.length, waiting, 'and announces no attempt')
  t.mock.timers.tick(60_000)
  assert.equal(f.attempts.length, 5)
  f.control.signal()
  assert.equal(f.attempts.length, 6)
  f.control.connected()
  assert.equal(f.control.current, 'connected')
})

test('signals are ignored while connected, in grace or already reconnecting', (t) => {
  const f = fixture(t)
  f.control.resume()
  f.control.connected()
  f.control.signal()
  f.control.lost()
  f.control.signal()
  t.mock.timers.tick(1000)
  f.control.signal()
  t.mock.timers.tick(100)
  assert.equal(f.attempts.length, 2)
  assert.deepEqual(f.waiting, [0, 1])
})

test('the Reconnect button starts a fresh visible budget at once', (t) => {
  const f = fixture(t)
  f.control.resume()
  for (const delay of [500, 1500, 3000]) {
    f.control.lost()
    t.mock.timers.tick(delay)
  }
  f.control.lost()
  assert.equal(f.control.current, 'disconnected')
  const count = f.attempts.length
  f.control.manual()
  assert.equal(f.control.current, 'reconnecting')
  assert.equal(f.attempts.length, count + 1)
  assert.equal(f.waiting.at(-1), 1)
  f.control.lost()
  t.mock.timers.tick(1500)
  assert.equal(f.attempts.length, count + 2)
  assert.equal(f.waiting.at(-1), 2)
})

test('the Reconnect button cancels a silent attempt still in flight', (t) => {
  const f = fixture(t)
  f.control.resume()
  for (const delay of [500, 1500, 3000]) {
    f.control.lost()
    t.mock.timers.tick(delay)
  }
  f.control.lost()
  f.control.signal()
  const count = f.attempts.length
  f.control.manual()
  assert.equal(f.control.current, 'reconnecting')
  assert.equal(f.waiting.at(-1), 1)
  assert.equal(f.attempts.length, count + 1)
  t.mock.timers.tick(12_000)
  assert.equal(f.timeouts(), 1)
  assert.equal(f.waiting.at(-1), 2)
})

test('returning to the foreground resets the budget and retries', (t) => {
  const f = fixture(t)
  f.control.resume()
  f.control.connected()
  f.control.lost()
  t.mock.timers.tick(1000)
  f.control.lost()
  t.mock.timers.tick(1500)
  f.control.lost()
  assert.equal(f.waiting.at(-1), 3)
  f.detach()
  t.mock.timers.tick(60_000)
  assert.equal(f.attempts.length, 3)
  f.attach()
  assert.equal(f.waiting.at(-1), 1, 'foreground restarts from the first attempt')
  assert.equal(f.attempts.length, 4)
  f.control.connected()
  assert.equal(f.control.current, 'connected')
})

test('foreground during grace restarts the grace period; disconnected tries once silently', (t) => {
  const f = fixture(t)
  f.control.resume()
  f.control.connected()
  f.control.lost()
  t.mock.timers.tick(800)
  f.detach()
  t.mock.timers.tick(60_000)
  f.attach()
  assert.equal(f.control.current, 'grace')
  t.mock.timers.tick(999)
  assert.equal(f.waiting.length, 1)
  t.mock.timers.tick(1)
  assert.equal(f.waiting.at(-1), 1)

  for (const delay of [1500, 3000]) {
    f.control.lost()
    t.mock.timers.tick(delay)
  }
  f.control.lost()
  assert.equal(f.control.current, 'disconnected')
  const waiting = f.waiting.length,
    attempts = f.attempts.length
  f.detach()
  t.mock.timers.tick(60_000)
  assert.equal(f.attempts.length, attempts, 'hidden views do not try')
  f.attach()
  assert.equal(f.attempts.length, attempts + 1)
  assert.equal(f.waiting.length, waiting, 'a foreground return stays disconnected while trying')
  f.control.lost()
  assert.equal(f.control.current, 'disconnected')
  t.mock.timers.tick(60_000)
  assert.equal(f.attempts.length, attempts + 1)
})

test('returning to the foreground while connected does nothing', (t) => {
  const f = fixture(t)
  f.control.resume()
  f.control.connected()
  t.mock.timers.tick(5000)
  f.detach()
  f.attach()
  assert.equal(f.control.current, 'connected')
  assert.equal(f.attempts.length, 1)
})

test('a socket open or connecting protocol without connected status times out within twelve seconds', (t) => {
  const f = fixture(t)
  f.control.resume()
  t.mock.timers.tick(11_999)
  assert.equal(f.timeouts(), 0)
  t.mock.timers.tick(1)
  assert.equal(f.timeouts(), 1)
  assert.equal(f.waiting.at(-1), 1)
  t.mock.timers.tick(500)
  assert.equal(f.attempts.length, 2)
  t.mock.timers.tick(12_000)
  assert.equal(f.timeouts(), 2)
  assert.equal(f.waiting.at(-1), 2)
})

test('brief connected flaps spend the same budget instead of retrying forever', (t) => {
  const f = fixture(t)
  f.control.resume()
  // First loss: retry one after 500 ms.
  f.control.lost()
  assert.equal(f.waiting.at(-1), 1)
  t.mock.timers.tick(500)
  // Connected for less than five seconds does not replenish the budget.
  f.control.connected()
  t.mock.timers.tick(4000)
  f.control.lost()
  t.mock.timers.tick(1000)
  assert.equal(f.waiting.at(-1), 2)
  f.control.connected()
  t.mock.timers.tick(4000)
  f.control.lost()
  t.mock.timers.tick(1000)
  assert.equal(f.waiting.at(-1), 3)
  f.control.connected()
  t.mock.timers.tick(4000)
  f.control.lost()
  t.mock.timers.tick(1000)
  assert.equal(f.control.current, 'disconnected')
  assert.equal(f.exhausted(), 1)
  t.mock.timers.tick(60_000)
  assert.equal(f.attempts.length, 4)
})

test('a connection stable for five seconds replenishes the budget', (t) => {
  const f = fixture(t)
  f.control.resume()
  f.control.lost()
  t.mock.timers.tick(500)
  f.control.connected()
  t.mock.timers.tick(3000)
  f.control.connected()
  t.mock.timers.tick(2000)
  f.control.lost()
  t.mock.timers.tick(1000)
  assert.equal(f.waiting.at(-1), 1, 'the budget was replenished after five stable seconds')
})

test('a lost link while hidden keeps its phase until the view returns', (t) => {
  const f = fixture(t)
  f.control.resume()
  f.control.connected()
  t.mock.timers.tick(5000)
  f.detach()
  f.control.lost()
  t.mock.timers.tick(60_000)
  assert.equal(f.attempts.length, 1)
  assert.equal(f.control.current, 'connected')
  f.attach()
  assert.equal(f.control.current, 'connected', 'the view judges its socket on return')
  f.control.lost()
  assert.equal(f.control.current, 'grace')
  t.mock.timers.tick(1000)
  assert.equal(f.waiting.at(-1), 1)
  assert.equal(f.attempts.length, 2)
})

test('hidden time cannot fire handshakes or replenish the budget', (t) => {
  const f = fixture(t)
  f.control.resume()
  f.detach()
  t.mock.timers.tick(12_000)
  assert.equal(f.timeouts(), 0)
  f.attach()
  assert.equal(f.waiting.at(-1), 1, 'foreground starts a visible attempt')
  f.control.connected()
  t.mock.timers.tick(2000)
  f.detach()
  t.mock.timers.tick(5000)
  f.attach()
  f.control.connected()
  f.control.lost()
  t.mock.timers.tick(1000)
  assert.equal(f.waiting.at(-1), 2, 'the paused stability timer did not replenish the budget')
})

test('authorization or connection removal stops retries', (t) => {
  const f = fixture(t)
  f.control.resume()
  f.control.lost(false)
  assert.equal(f.control.current, 'disconnected')
  assert.equal(f.exhausted(), 1)
  t.mock.timers.tick(60_000)
  f.control.resume()
  f.control.signal()
  t.mock.timers.tick(60_000)
  assert.equal(f.attempts.length, 1)
  assert.equal(f.waiting.length, 1)
})

for (const background of [false, true])
  test(`confirmed removal silently retires retries while ${background ? 'backgrounded' : 'visible'}`, (t) => {
    const f = fixture(t)
    f.control.resume()
    f.control.connected()
    if (background) f.detach()
    f.control.lost()
    const attempts = f.attempts.length,
      waiting = f.waiting.length
    f.control.stop()
    f.attach()
    f.control.signal()
    t.mock.timers.tick(60_000)
    assert.equal(f.attempts.length, attempts)
    assert.equal(f.waiting.length, waiting, 'removal showed another loading state')
    assert.equal(f.exhausted(), 0, 'normal window exit was reported as a connection error')
    assert.equal(f.timeouts(), 0)
  })

test('a newly confirmed window can reuse a removed identity without resetting exhausted budgets', (t) => {
  const f = fixture(t)
  f.control.resume()
  f.control.stop()
  f.control.resume()
  assert.equal(f.attempts.length, 1)
  f.control.resume(true)
  assert.deepEqual(f.attempts, [false, false])
  f.control.lost()
  t.mock.timers.tick(500)
  assert.equal(f.attempts.length, 3)
})

test('a runtime confirmed offline shows disconnected and waits for a signal', (t) => {
  const f = fixture(t)
  f.control.resume()
  f.control.connected()
  t.mock.timers.tick(5000)
  f.control.offline()
  assert.equal(f.control.current, 'disconnected')
  t.mock.timers.tick(60_000)
  assert.equal(f.attempts.length, 1)
  assert.equal(f.exhausted(), 0)
  f.control.signal()
  assert.equal(f.attempts.length, 2)
  assert.equal(f.waiting.length, 1)
  f.control.connected()
  assert.equal(f.control.current, 'connected')
})

test('a signal that arrives with no view shown waits until a view returns', (t) => {
  const f = fixture(t)
  f.control.resume()
  f.control.connected()
  t.mock.timers.tick(5000)
  f.control.offline()
  f.setActive(false)
  f.control.signal()
  assert.equal(f.attempts.length, 1, 'nothing connects without a view')
  f.setActive(true)
  f.control.resume()
  assert.equal(f.attempts.length, 2)
  assert.equal(f.waiting.length, 1, 'the remembered signal stays silent')
  f.control.connected()
  assert.equal(f.control.current, 'connected')
})

test('a silent attempt that fails keeps the card disconnected and says why', (t) => {
  const f = fixture(t)
  f.control.resume()
  for (const delay of [500, 1500, 3000]) {
    f.control.lost()
    t.mock.timers.tick(delay)
  }
  f.control.lost()
  assert.equal(f.control.current, 'disconnected')
  assert.equal(f.exhausted(), 1)
  const waiting = f.waiting.length
  f.control.signal()
  assert.equal(f.control.quiet, true)
  assert.equal(f.control.current, 'disconnected')
  f.control.lost()
  assert.equal(f.control.quiet, false)
  assert.equal(f.control.current, 'disconnected')
  assert.equal(f.exhausted(), 2, 'the failed silent attempt published its reason')
  assert.equal(f.waiting.length, waiting, 'nothing showed a reconnect attempt')
  t.mock.timers.tick(60_000)
  f.control.signal()
  assert.equal(f.attempts.length, 6, 'the card may still try silently')
})

test('a refused silent attempt stops trying', (t) => {
  const f = fixture(t)
  f.control.resume()
  f.control.connected()
  t.mock.timers.tick(5000)
  f.control.offline()
  f.control.signal()
  f.control.lost(false)
  assert.equal(f.control.current, 'disconnected')
  assert.equal(f.exhausted(), 1)
  t.mock.timers.tick(60_000)
  f.control.signal()
  assert.equal(f.attempts.length, 2)
})

test('a view returning while grace or a retry waits picks the attempt up', (t) => {
  const f = fixture(t)
  f.control.resume()
  f.control.connected()
  t.mock.timers.tick(5000)
  f.control.lost()
  assert.equal(f.control.current, 'grace')
  f.control.pause()
  t.mock.timers.tick(60_000)
  assert.equal(f.attempts.length, 1)
  f.control.resume()
  assert.equal(f.control.current, 'grace')
  t.mock.timers.tick(1000)
  assert.equal(f.waiting.at(-1), 1)
  assert.equal(f.attempts.length, 2)
  f.control.lost()
  assert.equal(f.waiting.at(-1), 2)
  f.control.pause()
  t.mock.timers.tick(60_000)
  assert.equal(f.attempts.length, 2)
  f.control.resume()
  assert.equal(f.attempts.length, 3, 'the waiting retry connects as the view returns')
  assert.equal(f.attempts.at(-1), true)
  assert.equal(f.waiting.at(-1), 2)
  f.control.connected()
  assert.equal(f.control.current, 'connected')
})

test('a view returning to a link that died while detached reconnects after grace', (t) => {
  const f = fixture(t)
  f.control.resume()
  f.control.connected()
  t.mock.timers.tick(5000)
  f.detach()
  f.control.lost()
  t.mock.timers.tick(60_000)
  assert.equal(f.attempts.length, 1)
  f.setActive(true)
  f.control.resume()
  assert.equal(f.control.current, 'grace')
  assert.equal(f.waiting.length, 1, 'the grace period shows nothing')
  t.mock.timers.tick(1000)
  assert.equal(f.waiting.at(-1), 1)
  assert.equal(f.attempts.length, 2)
})
