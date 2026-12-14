import test from 'node:test'
import assert from 'node:assert/strict'
import {
  pickerChecked,
  pickerChoice,
  pickerGroups,
  pickerWindowChoice,
  updatePickerSelection,
} from './window-picker.ts'
import type { Connection, Runtime, RuntimeResource, WindowResource } from '../../api/types.ts'

const idle = (id: string, name: string): WindowResource => ({
  id,
  name,
  status: 'idle',
  panes: [{ id: `${id}-pane`, name: '1', active: true, status: 'idle' }],
})

test('window picker retains configured connection order and excludes added windows from group selection after space moves', () => {
  const connections = [
    { id: 'b', name: 'Second machine', transport: 'local' as const },
    { id: 'a', name: 'First machine', transport: 'local' as const },
  ] satisfies Connection[]
  const runtimes = [
    { id: 'rb', connectionId: 'b', name: 'TUI', runtime: 'herdr' },
    { id: 'ra', connectionId: 'a', name: 'Core', runtime: 'hc' },
  ] satisfies Runtime[]
  const resources: RuntimeResource[] = [
    {
      id: 'ra',
      name: 'Core',
      runtime: 'hc',
      status: 'connected',
      readAt: 0,
      spaces: [{ id: 'space', name: 'Work', windows: [idle('w', 'Agent')] }],
    },
    {
      id: 'rb',
      name: 'TUI',
      runtime: 'herdr',
      status: 'connected',
      readAt: 0,
      spaces: [
        {
          id: 'moved',
          name: 'Work',
          windows: [idle('existing', 'Editor'), idle('new', 'Agent')],
        },
      ],
    },
  ]
  const groups = pickerGroups(connections, runtimes, resources, '', new Set(['rb/existing']))
  assert.deepEqual(
    groups.map((group) => group.runtimeId),
    ['rb', 'ra'],
  )
  assert.deepEqual(groups[0]!.eligible, ['rb/moved/new'])
  assert.equal(groups[0]!.spaces[0]!.windows[0]!.added, true)
  assert.deepEqual(
    pickerGroups(connections, runtimes, resources, 'editor', new Set(['rb/existing']))[0]!.eligible,
    [],
  )
  assert.equal(pickerGroups(connections, runtimes, resources, 'first machine', new Set()).length, 1)
})

test('a single choice names a window by its runtime and window, never the space holding it', () => {
  const choice = pickerWindowChoice('runtime-a', 'window-1')
  assert.equal(choice, 'runtime-a/window-1')
  assert.deepEqual(pickerChoice(choice), { runtimeId: 'runtime-a', windowId: 'window-1' })
  assert.deepEqual(pickerChoice('runtime-a'), { runtimeId: 'runtime-a' })
  assert.equal(pickerChoice(''), undefined)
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

test('window search includes the displayed active terminal title and follows title changes', () => {
  const connections = [
    { id: 'connection', name: 'Machine', transport: 'local' as const },
  ] satisfies Connection[]
  const runtimes: Runtime[] = [
    { id: 'runtime', connectionId: 'connection', name: 'TUI', runtime: 'herdr' },
  ]
  const window = {
    id: 'tab',
    name: '3',
    status: 'working' as const,
    panes: [
      {
        id: 'first',
        name: '1',
        active: false,
        status: 'idle' as const,
        terminalTitle: 'Hidden task',
      },
      {
        id: 'second',
        name: '2',
        active: true,
        status: 'working' as const,
        terminalTitle: '分析 Canvas',
      },
    ],
  }
  const resources: RuntimeResource[] = [
    {
      id: 'runtime',
      name: 'TUI',
      runtime: 'herdr',
      status: 'online',
      readAt: 0,
      spaces: [{ id: 'space', name: 'Work', windows: [window] }],
    },
  ]
  assert.equal(
    pickerGroups(connections, runtimes, resources, '分析 canvas', new Set())[0]?.eligible[0],
    'runtime/space/tab',
  )
  assert.equal(pickerGroups(connections, runtimes, resources, 'hidden task', new Set()).length, 0)
  window.panes[1]!.terminalTitle = 'Next task'
  assert.equal(pickerGroups(connections, runtimes, resources, '分析 canvas', new Set()).length, 0)
  assert.deepEqual(
    pickerGroups(connections, runtimes, resources, 'NEXT TASK', new Set(['runtime/tab']))[0]
      ?.eligible,
    [],
  )
})
