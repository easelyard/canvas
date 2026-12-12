import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

// Scene code addresses a card by the Runtime and window it shows, and the card publishes them as
// data-runtime-id/data-window-id. A sweep that renamed only one side left selection, read focus,
// reveal and minimap lookups reading an attribute no card sets, so these tests hold both sides
// to the same keys and keep the Overview's group kinds and classes in step.
const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8')
const terminal = read('../../../components/terminal/TerminalNode.vue')
const create = read('../../../components/canvas/OverviewCreateNode.vue')
const focus = read('./focus.ts')
const windows = read('./windows.ts')
const graph = read('./graph.ts')
const stage = read('../../../components/canvas/CanvasStage.vue')
const groups = read('../../../components/canvas/GroupNode.vue')
const style = read('../../../assets/css/style.css')

test('a terminal card publishes the runtime its readers look for', () => {
  assert.match(terminal, /:data-runtime-id="data\.runtimeId"/)
  assert.match(terminal, /:data-window-id="data\.windowId"/)
  assert.match(focus, /element\.dataset\.runtimeId/)
  assert.match(focus, /element\.dataset\.windowId/)
  assert.doesNotMatch(focus, /dataset\.connectionId/)
  assert.match(windows, /\[data-runtime-id="\$\{target\.runtimeId\}"\]\[data-window-id=/)
})

test('the Overview create tile carries the key its reveal handler reads', () => {
  assert.match(create, /:data-runtime-id="data\.runtimeId"/)
  assert.match(create, /runtimeId: string/)
  assert.match(windows, /control\?\.dataset\.runtimeId/)
})

test('the minimap pages and quiets windows by runtime', () => {
  assert.match(stage, /`\$\{node\.data\.runtimeId\}\/\$\{node\.data\.windowId\}`/)
  assert.match(stage, /dnd\.windowMuted\(node\.data\.runtimeId, node\.data\.windowId\)/)
  assert.doesNotMatch(stage, /node\.data\.connectionId/)
})

test('the Overview draws connection, runtime and space groups of their own', () => {
  assert.match(graph, /kind: 'connection'/)
  assert.match(graph, /kind: 'runtime'/)
  assert.match(groups, /kind: 'connection' \| 'runtime' \| 'space'/)
  assert.match(groups, /v-else-if="data\.kind === 'runtime'"/)
  assert.match(style, /\.connection-group \{/)
  assert.match(style, /\.runtime-label,/)
  assert.doesNotMatch(style, /\.source-group|\.source-symbol|\.source-count|\.source-type/)
})
