import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')
const terminal = read('../../../components/terminal/TerminalNode.vue')
const create = read('../../../components/canvas/OverviewCreateNode.vue')
const focus = read('./focus.ts')
const windows = read('./windows.ts')

test('focus and creation find a card by its public terminal id', () => {
  assert.match(terminal, /:data-runtime-id="data\.runtimeId"/)
  assert.match(terminal, /:data-terminal-id="data\.terminalId"/)
  assert.match(focus, /element\.dataset\.terminalId/)
  assert.doesNotMatch(focus, /dataset\.connectionId/)
  assert.match(windows, /requestFocus\(\{ kind: 'terminal', id: terminalId \}, 'canvas'\)/)
})

test('the Overview create tile carries the key its reveal handler reads', () => {
  assert.match(create, /:data-runtime-id="data\.runtimeId"/)
  assert.match(create, /runtimeId: string/)
  assert.match(windows, /control\?\.dataset\.runtimeId/)
})
