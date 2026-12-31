import test from 'node:test'
import assert from 'node:assert/strict'
import { pickerChecked, pickerGroups, updatePickerSelection } from './window-picker.ts'
import type { Connection, Runtime, RuntimeSnapshot, TerminalSnapshot } from '../../api/types.ts'

const connections: Connection[] = [
  { id: 'b', name: 'Second machine', transport: 'local' },
  { id: 'a', name: 'First machine', transport: 'local' },
]
const runtimes: Runtime[] = [
  { id: 'rb', connectionId: 'b', name: 'TUI', runtime: 'herdr' },
  { id: 'ra', connectionId: 'a', name: 'Core', runtime: 'hc' },
]
const terminal = (id: string, name: string, titles: string[] = []): TerminalSnapshot => ({
  id,
  name,
  status: 'idle',
  // The last pane is the active one.
  panes: titles.map((terminalTitle, index) => ({
    id: `${id}-${index}`,
    name: String(index + 1),
    active: index === titles.length - 1,
    status: 'idle',
    terminalTitle,
  })),
})
const listing = (id: string, terminals: TerminalSnapshot[]): RuntimeSnapshot => ({
  id,
  name: id,
  runtime: 'herdr',
  status: 'online',
  readAt: 0,
  revision: 0,
  spaces: [{ id: 'space', name: 'Work', terminals }],
})
const groups = (topology: RuntimeSnapshot[], query = '', added: string[] = []) =>
  pickerGroups(connections, runtimes, topology, query, new Set(added))

test('groups keep the configured connection order and offer only windows not yet added', () => {
  const topology = [
    listing('ra', [terminal('w', 'Agent')]),
    listing('rb', [terminal('existing', 'Editor'), terminal('new', 'Agent')]),
  ]
  const all = groups(topology, '', ['existing'])
  assert.deepEqual(
    all.map((group) => [group.runtimeId, group.eligible]),
    [
      ['rb', ['new']],
      ['ra', ['w']],
    ],
  )
  assert.equal(all[0]!.spaces[0]!.terminals[0]!.added, true)
  assert.deepEqual(groups(topology, 'editor', ['existing'])[0]!.eligible, [])
  assert.equal(groups(topology, 'first machine').length, 1)
})

test('tri-state bulk selection modifies only eligible visible keys and preserves other selections', () => {
  const keys = ['first', 'second']
  assert.equal(pickerChecked(keys, new Set()), false)
  assert.equal(pickerChecked(keys, new Set(['first'])), 'indeterminate')
  assert.equal(pickerChecked(keys, new Set(keys)), true)
  assert.equal(pickerChecked([], new Set(['first'])), false)
  assert.deepEqual(updatePickerSelection(['outside', 'first'], keys, true), [
    'outside',
    'first',
    'second',
  ])
  assert.deepEqual(updatePickerSelection(['outside', 'first'], keys, false), ['outside'])
})

test('search matches the title of the active pane, not of the others', () => {
  const topology = [listing('rb', [terminal('tab', '3', ['Hidden task', '分析 Canvas'])])]
  assert.deepEqual(groups(topology, '分析 canvas')[0]?.eligible, ['tab'])
  assert.equal(groups(topology, 'hidden task').length, 0)
})
