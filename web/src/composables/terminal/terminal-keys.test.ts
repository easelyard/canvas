import { test } from 'node:test'
import assert from 'node:assert/strict'
import { TerminalInputHold } from '../../utils/terminal/terminal-input-hold.ts'
import { handleKey, sendInput } from './terminal-keys.ts'
import { initialStatus, setModifiers, type Session } from './terminal-session.ts'

/** A terminal open on a phone, in control of its window. */
function phone() {
  const sent: string[] = []
  const session = {
    target: { runtimeId: 'cvu_1', terminalId: 'cvt_1' },
    state: { ...initialStatus(), status: 'connected' },
    mobile: true,
    magnified: true,
    listeners: new Set(),
    changed() {},
    touchpad: { cancel() {}, refresh() {} },
    selection: { clear() {} },
    settings: {},
    clipboard: { key: () => undefined },
    input: new TerminalInputHold(),
    connection: {
      open: true,
      send: (message: { type: string; data?: string }) => {
        if (message.type === 'input') sent.push(message.data!)
      },
    },
  } as unknown as Session
  return { session, sent }
}
const keydown = (key: string, fields: Partial<KeyboardEvent> = {}) =>
  ({ type: 'keydown', key, getModifierState: () => false, ...fields }) as KeyboardEvent

test('a latched modifier waits for the character a soft keyboard sends after its key', () => {
  const { session, sent } = phone()
  setModifiers(session, { ctrl: true })
  assert.equal(handleKey(session, keydown('Unidentified', { keyCode: 229 })), 'native')
  sendInput(session, 'c')
  sendInput(session, 'c')
  assert.deepEqual(sent, ['\x1b[99;5u', 'c'])
})

test('a chord goes to the window, except from a composition', () => {
  const { session, sent } = phone()
  const ctrl = { ctrlKey: true }
  assert.equal(handleKey(session, keydown('c', ctrl)), 'sent')
  assert.equal(handleKey(session, keydown('c', { ...ctrl, isComposing: true })), 'native')
  assert.deepEqual(sent, ['\x1b[99;5u'])
})
