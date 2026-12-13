import { test } from 'node:test'
import assert from 'node:assert/strict'
import { filterConnectionTree } from './connection-tree.ts'
import type {
  Connection,
  ProgramStatus,
  Runtime,
  RuntimeResource,
  WindowResource,
} from '../../api/types.ts'

const window = (
  id: string,
  name: string,
  status: ProgramStatus,
  terminalTitle?: string,
): WindowResource => ({
  id,
  name,
  status,
  panes: [
    {
      id: `${id}-pane`,
      name: '1',
      active: true,
      status,
      ...(terminalTitle ? { terminalTitle } : {}),
    },
  ],
})
const connections: Connection[] = [
  { id: 'machine', name: 'Build box', transport: 'ssh', target: 'ssh://dev@build' },
  { id: 'laptop', name: 'Laptop', transport: 'local' },
  { id: 'phone', name: 'Phone', transport: 'connect' },
]
const runtimes: Runtime[] = [
  { id: 'core', connectionId: 'machine', name: 'Core', runtime: 'hc' },
  { id: 'tui', connectionId: 'machine', name: 'TUI', runtime: 'herdr' },
  { id: 'solo', connectionId: 'laptop', name: 'Solo', runtime: 'herdr' },
  { id: 'pending', connectionId: 'laptop', name: 'Pending', runtime: 'hc' },
]
const resources: RuntimeResource[] = [
  {
    id: 'core',
    name: 'Core',
    runtime: 'hc',
    status: 'online',
    readAt: 0,
    spaces: [
      {
        id: 'front',
        name: 'Frontend',
        windows: [window('dev', 'Dev server', 'working', 'vite'), window('tests', 'Tests', 'done')],
      },
      { id: 'back', name: 'Backend', windows: [window('api', 'API', 'idle')] },
    ],
  },
  {
    id: 'tui',
    name: 'TUI',
    runtime: 'herdr',
    status: 'offline',
    readAt: 0,
    spaces: [{ id: 'main', name: 'Herdr main', windows: [window('shell', 'Shell', 'working')] }],
  },
  {
    id: 'solo',
    name: 'Solo',
    runtime: 'herdr',
    status: 'online',
    readAt: 0,
    spaces: [{ id: 'notes', name: 'Notes', windows: [window('daily', 'Daily', 'attention')] }],
  },
]
const filter = (query: string, masked?: (runtimeId: string, windowId: string) => boolean) =>
  filterConnectionTree(connections, runtimes, resources, query, masked)

const spaceNames = (tree: ReturnType<typeof filter>) =>
  tree.flatMap((group) =>
    group.runtimes.flatMap((branch) => branch.spaces.map((space) => space.space.name)),
  )
const windowNames = (tree: ReturnType<typeof filter>) =>
  tree.flatMap((group) =>
    group.runtimes.flatMap((branch) =>
      branch.spaces.flatMap((space) => space.windows.map((window) => window.window.name)),
    ),
  )

test('an empty query leaves the whole tree, including a runtime without a listing', () => {
  const tree = filter('')
  assert.deepEqual(
    tree.map((group) => group.connection.id),
    ['machine', 'laptop', 'phone'],
  )
  assert.deepEqual(
    tree[1]!.runtimes.map((branch) => branch.runtime.id),
    ['solo', 'pending'],
  )
  assert.deepEqual(tree[1]!.runtimes[1], { runtime: runtimes[3], spaces: [] })
  assert.deepEqual(windowNames(tree), ['Dev server', 'Tests', 'API', 'Shell', 'Daily'])
})

test('a connection name or address match keeps its whole group', () => {
  for (const query of ['build', 'dev@build', 'DEV@BUILD', '  build  ']) {
    const tree = filter(query)
    assert.equal(tree.length, 1)
    assert.equal(tree[0]!.connection.id, 'machine')
    assert.deepEqual(
      tree[0]!.runtimes.map((branch) => branch.runtime.id),
      ['core', 'tui'],
    )
    assert.deepEqual(windowNames(tree), ['Dev server', 'Tests', 'API', 'Shell'])
  }
  assert.deepEqual(filter('ssh://'), [], 'the scheme is stripped from what search reads')
  assert.deepEqual(
    filterConnectionTree(connections, runtimes, resources, 'local').map(
      (group) => group.connection.id,
    ),
    ['laptop'],
    'a transport with no address reads by its own name',
  )
})

test('a runtime match keeps that runtime whole; a space keeps only that space', () => {
  const runtimeMatch = filter('tui')
  assert.deepEqual(
    runtimeMatch[0]!.runtimes.map((branch) => branch.runtime.id),
    ['tui'],
  )
  assert.deepEqual(spaceNames(runtimeMatch), ['Herdr main'])
  assert.deepEqual(windowNames(runtimeMatch), ['Shell'])

  const spaceMatch = filter('backend')
  assert.deepEqual(
    spaceMatch[0]!.runtimes.map((branch) => branch.runtime.id),
    ['core'],
  )
  assert.deepEqual(spaceNames(spaceMatch), ['Backend'])
  assert.deepEqual(windowNames(spaceMatch), ['API'])
})

test('a window matches by its name or its live terminal title, narrowed to that window', () => {
  const named = filter('daily')
  assert.deepEqual(
    named.map((group) => group.connection.id),
    ['laptop'],
  )
  assert.deepEqual(
    named[0]!.runtimes.map((branch) => branch.runtime.id),
    ['solo'],
  )
  assert.deepEqual(spaceNames(named), ['Notes'])
  assert.deepEqual(windowNames(named), ['Daily'])

  const titled = filter('VITE')
  assert.deepEqual(
    titled[0]!.runtimes.map((branch) => branch.runtime.id),
    ['core'],
  )
  assert.deepEqual(spaceNames(titled), ['Frontend'])
  assert.deepEqual(windowNames(titled), ['Dev server'])
})

test('a runtime without a listing is found by name and absent from a branch match', () => {
  assert.deepEqual(filter('pending')[0]!.runtimes, [{ runtime: runtimes[3], spaces: [] }])
  assert.deepEqual(filter('nothing here'), [], 'no match leaves nothing')
})

test('a window keeps the status its dot shows, quieted or on an offline listing', () => {
  assert.deepEqual(filter('vite')[0]!.runtimes[0]!.spaces[0]!.windows[0], {
    window: resources[0]!.spaces[0]!.windows[0],
    status: 'working',
  })
  const masked = filter('vite', (runtimeId, windowId) => runtimeId === 'core' && windowId === 'dev')
  assert.equal(masked[0]!.runtimes[0]!.spaces[0]!.windows[0]!.status, 'unknown')
  assert.equal(filter('shell')[0]!.runtimes[0]!.spaces[0]!.windows[0]!.status, 'unknown')
})
