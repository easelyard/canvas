import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { copyText, TerminalClipboard } from './clipboard.ts'
import { installNotices } from './notify.ts'
import type { ProgramCopyMode } from './terminal/terminal-settings.ts'

// Copy feedback is a notice; the last one shown is what the user sees.
const notices: Array<{ color?: string; actions?: unknown[] }> = []
installNotices((notice) => notices.push({ color: String(notice.color), actions: notice.actions }))
const feedback = () => (notices.at(-1)?.color === 'error' ? 'failed' : 'copied')

function clipboardEnvironment(
  t: TestContext,
  writeText?: (text: string) => Promise<void>,
  legacy = false,
) {
  const element = class {}
  const values = {
    HTMLElement: element,
    HTMLInputElement: class extends element {},
    HTMLTextAreaElement: class extends element {},
    document: Object.assign(new EventTarget(), {
      activeElement: null,
      fullscreenElement: null,
      body: { append() {} },
      getSelection: () => null,
      createElement: () => ({ style: {}, setAttribute() {}, focus() {}, select() {}, remove() {} }),
      execCommand: () => legacy,
    }),
    navigator: { clipboard: writeText ? { writeText } : undefined },
  }
  for (const [key, value] of Object.entries(values)) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, value })
    t.after(() => {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    })
  }
}

test("a copy in another window asks that window's clipboard", async (t) => {
  const globalWrites: string[] = [],
    windowWrites: string[] = []
  clipboardEnvironment(t, async (text) => void globalWrites.push(text))
  const other = Object.assign(new EventTarget(), {
    activeElement: null,
    fullscreenElement: null,
    body: { append() {} },
    getSelection: () => null,
    createElement: () => ({ style: {}, setAttribute() {}, focus() {}, select() {}, remove() {} }),
    execCommand: () => false,
    defaultView: {
      navigator: {
        clipboard: { writeText: async (text: string) => void windowWrites.push(text) },
      },
    },
  })
  assert.equal(await copyText('detached', {}, { document: other as unknown as Document }), true)
  assert.deepEqual([windowWrites, globalWrites], [['detached'], []])
})

test('legacy HTTP copy reports its completed write', async (t) => {
  clipboardEnvironment(t, undefined, true)
  assert.equal(await copyText('selected terminal text'), true)
  assert.equal(feedback(), 'copied')
})

test('secure fallback waits for clipboard completion before reporting success', async (t) => {
  const pending = Promise.withResolvers<void>()
  clipboardEnvironment(t, () => pending.promise)
  const previous = notices.length
  const copying = copyText('selection')
  assert.equal(notices.length, previous)
  pending.resolve()
  assert.equal(await copying, true)
  assert.equal(feedback(), 'copied')
})

test('a rejected clipboard write reports failure rather than early success', async (t) => {
  clipboardEnvironment(t, async () => {
    throw new Error('Permission denied')
  })
  assert.equal(await copyText('selection'), false)
  assert.equal(feedback(), 'failed')
})

test('an older failed write cannot replace feedback from a newer successful copy', async (t) => {
  const pending = Promise.withResolvers<void>()
  clipboardEnvironment(t, (text) => (text === 'older' ? pending.promise : Promise.resolve()))
  const older = copyText('older')
  assert.equal(await copyText('newer'), true)
  const latest = notices.length
  pending.reject(new Error('Late rejection'))
  assert.equal(await older, false)
  assert.equal(notices.length, latest)
})

test('empty and oversized content never attempt a clipboard write', async (t) => {
  let writes = 0
  clipboardEnvironment(t, async () => {
    writes++
  })
  assert.equal(await copyText(''), false)
  assert.equal(await copyText('a'.repeat(1024 * 1024 + 1)), false)
  assert.equal(writes, 0)
  assert.equal(feedback(), 'failed')
})

function terminalClipboard(
  t: TestContext,
  controlsInput = true,
  programCopy: ProgramCopyMode = 'gesture',
  refuse = false,
) {
  const writes: string[] = []
  let clipboard: TerminalClipboard
  t.after(() => clipboard?.dispose())
  clipboardEnvironment(t, async (text) => {
    if (refuse) throw new Error('Document is not focused')
    writes.push(text)
  })
  const surface = Object.assign(new EventTarget(), { ownerDocument: document })
  Object.assign(document, { hasFocus: () => true, visibilityState: 'visible' })
  let selected = '',
    focused = true
  clipboard = new TerminalClipboard(surface as unknown as HTMLElement, {
    visible: () => true,
    controlsInput: () => controlsInput,
    focused: () => focused,
    selection: () => selected,
    selects: (event) => event.shiftKey,
    programCopy: () => programCopy,
  })
  return {
    clipboard,
    surface,
    writes,
    select: (text: string) => {
      selected = text
    },
    blur: () => {
      focused = false
    },
    osc: (text: string) => clipboard.programCopy(btoa(text)),
  }
}

const copyKey = (fields: Partial<KeyboardEvent> = {}) =>
  ({
    type: 'keydown',
    code: 'KeyC',
    key: 'c',
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    isTrusted: true,
    ...fields,
  }) as KeyboardEvent

const pointerEvent = (type: string, fields: Record<string, unknown> = {}) => {
  const event = new Event(type)
  for (const [key, value] of Object.entries({
    isTrusted: true,
    button: 0,
    screenX: 0,
    screenY: 0,
    detail: 1,
    shiftKey: false,
    ...fields,
  }))
    Object.defineProperty(event, key, { value })
  return event
}

test('a copy gesture follows its document only while the button is held', async (t) => {
  const f = terminalClipboard(t)
  f.select('dragged selection')
  f.surface.dispatchEvent(pointerEvent('mousedown', { shiftKey: true }))
  document.dispatchEvent(pointerEvent('mousemove', { screenX: 10 }))
  document.dispatchEvent(pointerEvent('mouseup', { screenX: 10 }))
  await Promise.resolve()
  assert.deepEqual(f.writes, ['dragged selection'])
  // Once released, the document is no longer watched.
  f.select('later selection')
  document.dispatchEvent(pointerEvent('mousemove', { screenX: 20 }))
  document.dispatchEvent(pointerEvent('mouseup', { screenX: 20 }))
  await Promise.resolve()
  assert.deepEqual(f.writes, ['dragged selection'])
})

test('focus moving inside a detached terminal keeps its copy gesture', async (t) => {
  const f = terminalClipboard(t)
  f.select('dragged selection')
  const child = { nodeType: 1 }
  Object.assign(f.surface, { contains: (node: unknown) => node === child })
  f.surface.dispatchEvent(pointerEvent('mousedown', { shiftKey: true }))
  document.dispatchEvent(pointerEvent('mousemove', { screenX: 10 }))
  const focusout = new Event('focusout')
  Object.defineProperty(focusout, 'relatedTarget', { value: child })
  f.surface.dispatchEvent(focusout)
  document.dispatchEvent(pointerEvent('mouseup', { screenX: 10 }))
  await Promise.resolve()
  assert.deepEqual(f.writes, ['dragged selection'])
})

test('a reset ends a copy gesture before its button is released', async (t) => {
  const f = terminalClipboard(t)
  f.select('abandoned selection')
  f.surface.dispatchEvent(pointerEvent('mousedown', { shiftKey: true }))
  document.dispatchEvent(pointerEvent('mousemove', { screenX: 10 }))
  f.clipboard.reset()
  document.dispatchEvent(pointerEvent('mouseup', { screenX: 10 }))
  await Promise.resolve()
  assert.deepEqual(f.writes, [])
})

test('copy chords consume only a local selection; empty-selection Cmd+C reaches the client', async (t) => {
  const f = terminalClipboard(t)
  for (const chord of [
    { metaKey: true },
    { ctrlKey: true, shiftKey: true },
    { key: 'Insert', code: 'Insert', ctrlKey: true },
  ]) {
    f.select('local selection')
    assert.equal(f.clipboard.key(copyKey(chord)), 'sent')
    f.select('')
    assert.equal(f.clipboard.key(copyKey(chord)), undefined)
  }
  await Promise.resolve()
  assert.deepEqual(f.writes, Array(3).fill('local selection'))
})

test('Ctrl+C retains terminal input semantics even with browser selection', (t) => {
  const f = terminalClipboard(t)
  f.select('local selection')
  assert.equal(f.clipboard.key(copyKey({ ctrlKey: true })), undefined)
  assert.deepEqual(f.writes, [])
})

test('program clipboard output needs an initiating trusted copy gesture and is consumed once', async (t) => {
  const f = terminalClipboard(t)
  f.osc('unsolicited')
  f.clipboard.key(copyKey({ metaKey: true, isTrusted: false }))
  f.osc('synthetic')
  f.clipboard.key(copyKey({ metaKey: true }))
  f.osc('initiated')
  f.osc('replayed')
  await Promise.resolve()
  assert.deepEqual(f.writes, ['initiated'])
})

test('a touch selection permits one program copy while the keyboard is closed', async (t) => {
  const f = terminalClipboard(t)
  f.blur()
  f.clipboard.touchSelectionCompleted()
  f.osc('selected')
  f.osc('replayed')
  await Promise.resolve()
  assert.deepEqual(f.writes, ['selected'])
})

test('a paste chord is left to the browser and unreadable program output is ignored', async (t) => {
  const f = terminalClipboard(t)
  assert.equal(f.clipboard.key(copyKey({ code: 'KeyV', key: 'v', ctrlKey: true })), 'native')
  f.clipboard.key(copyKey({ metaKey: true }))
  f.clipboard.programCopy('not base64!')
  await Promise.resolve()
  assert.deepEqual(f.writes, [])
})

test('passive viewers cannot write a shared client clipboard response', async (t) => {
  const f = terminalClipboard(t, false)
  f.clipboard.key(copyKey({ metaKey: true }))
  f.osc('from another viewer')
  await Promise.resolve()
  assert.deepEqual(f.writes, [])
})

test('by default a program copy reaches the clipboard of the browser controlling input, without a gesture', async (t) => {
  const f = terminalClipboard(t, true, 'allow')
  f.osc('yanked')
  await new Promise((resolve) => setTimeout(resolve))
  assert.deepEqual(f.writes, ['yanked'])
})

test('without a gesture, passive viewers and unreadable program output still never write', async (t) => {
  const passive = terminalClipboard(t, false, 'allow')
  passive.osc('from another viewer')
  passive.clipboard.programCopy('not base64!')
  await new Promise((resolve) => setTimeout(resolve))
  assert.deepEqual(passive.writes, [])
})

test('a program copy the browser refuses waits in a notice whose Copy button writes it', async (t) => {
  const f = terminalClipboard(t, true, 'allow', true)
  const before = notices.length
  f.osc('build finished')
  await new Promise((resolve) => setTimeout(resolve))
  const offered = notices.slice(before).find((notice) => notice.actions?.length)
  assert(offered, 'a refused copy is offered with an action')
  assert.deepEqual(f.writes, [])
  assert(!notices.slice(before).some((notice) => notice.color === 'error'))
})
