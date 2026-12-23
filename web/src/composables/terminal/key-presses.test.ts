import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { effectScope, ref } from 'vue'
import { emptyModifiers, type TerminalModifiers } from '../../utils/terminal/terminal-input.ts'
import { useKeyPresses } from './key-presses.ts'

function keyboard(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const globals = globalThis as unknown as Record<string, unknown>
  const before = { window: globals.window, document: globals.document }
  Object.assign(globals, { window: new EventTarget(), document: new EventTarget() })
  const scope = effectScope()
  t.after(() => {
    scope.stop()
    Object.assign(globals, before)
  })

  const latched = ref(emptyModifiers())
  const sent: [string, TerminalModifiers | undefined][] = []
  const presses = scope.run(() =>
    useKeyPresses({
      enabled: () => true,
      modifiers: () => latched.value,
      setModifiers: (value) => (latched.value = value),
      send: (key, modifiers) => sent.push([key, modifiers]),
    }),
  )!
  const button = {
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 40, bottom: 40 }),
    setPointerCapture() {},
    hasPointerCapture: () => false,
  }
  function pointer(id: number, pointerType = 'touch') {
    const event = (x: number, y: number) =>
      ({
        button: 0,
        pointerId: id,
        pointerType,
        isPrimary: id === 1,
        clientX: x,
        clientY: y,
        currentTarget: button,
        preventDefault() {},
        stopPropagation() {},
      }) as unknown as PointerEvent
    return {
      down: (key: string) => presses.on(key).pointerdown(event(20, 20)),
      move: (x: number, y: number) => presses.on('').pointermove(event(x, y)),
      up: () => presses.on('').pointerup(event(20, 20)),
      cancel: () => presses.on('').pointercancel(event(20, 20)),
    }
  }
  return { presses, pointer, sent, latched, wait: (ms: number) => t.mock.timers.tick(ms) }
}

test('a modifier held with a key is a chord, and lasts as long as it is held', (t) => {
  const { pointer, sent, latched, presses } = keyboard(t)
  const thumb = pointer(1),
    finger = pointer(2)
  thumb.down('Control')
  assert.equal(presses.pressed('Control'), true)
  finger.down('c')
  finger.up()
  assert.deepEqual(sent, [['c', { ...emptyModifiers(), ctrl: true }]])
  // The terminal drops its latch with the key; the finger still on the modifier keeps it down.
  latched.value = emptyModifiers()
  assert.equal(presses.pressed('Control'), true)
  thumb.cancel()
  assert.equal(presses.pressed('Control'), false)
  assert.equal(latched.value.ctrl, false)
})

test('a tapped modifier latches, and a cancelled one goes back to what it was', (t) => {
  const { pointer, latched } = keyboard(t)
  const finger = pointer(1)
  finger.down('Shift')
  finger.up()
  assert.equal(latched.value.shift, true)
  finger.down('Shift')
  assert.equal(latched.value.shift, false)
  finger.cancel()
  assert.equal(latched.value.shift, true)
})

test('a touch types when it lifts, or repeats once it has rested on the key', (t) => {
  const { pointer, sent, wait } = keyboard(t)
  const finger = pointer(1)
  const typed = () => sent.map(([key]) => key).join('')
  finger.down('a')
  assert.equal(typed(), '')
  finger.up()
  assert.equal(typed(), 'a')
  finger.down('b')
  wait(400)
  assert.equal(typed(), 'ab')
  wait(80)
  wait(80)
  finger.up()
  wait(1000)
  assert.equal(typed(), 'abbb')
})

test('a touch that becomes a scroll types nothing', (t) => {
  const { pointer, sent, wait } = keyboard(t)
  const finger = pointer(1)
  finger.down('a')
  finger.move(20, 30)
  wait(1000)
  finger.up()
  assert.deepEqual(sent, [])
})

test('a mouse types at once and may move within the key', (t) => {
  const { pointer, sent } = keyboard(t)
  const mouse = pointer(1, 'mouse')
  mouse.down('Enter')
  mouse.move(20, 35)
  mouse.up()
  assert.deepEqual(sent, [['Enter', emptyModifiers()]])
})
