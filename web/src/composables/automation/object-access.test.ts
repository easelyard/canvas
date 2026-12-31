import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import type { AutomationSessionView } from '../../../../shared/automation.ts'
import type { AutomationPreset, AutomationAccess } from '../../../../shared/automation.ts'
import type { Decision, Permission, Rule } from '../../../../shared/operations.ts'
import type { AutomationObject } from '../../utils/automation/automation-objects.ts'

if (typeof globalThis.window === 'undefined') {
  const location = {
    href: 'http://localhost/',
    origin: 'http://localhost',
    pathname: '/',
    search: '',
    hash: '',
  }
  Object.assign(globalThis, {
    __CANVAS_FRONTEND_BUILD__: { version: '1.0.0' },
    location,
    window: {
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() {},
      location,
    },
    localStorage: {
      getItem: () => null,
      setItem() {},
      removeItem() {},
    },
  })
}

registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith('.vue')) {
      return { format: 'module', shortCircuit: true, source: 'export default {}' }
    }
    const result = nextLoad(url, context)
    const text =
      typeof result.source === 'string'
        ? result.source
        : result.source instanceof Uint8Array
          ? Buffer.from(result.source).toString('utf8')
          : undefined
    if (text?.includes('import.meta.env')) {
      return {
        ...result,
        source: text.replaceAll('import.meta.env', '({ BASE_URL: "/" })'),
      }
    }
    return result
  },
})

const { inheritedLevel, selectedLevel } = await import('./object-access.ts')

function session(
  preset: AutomationPreset,
  rules: Rule[] = [],
  grants: Array<{ terminalId: string; access: AutomationAccess }> = [],
): AutomationSessionView {
  return {
    id: 's1',
    name: 'agent',
    connectionId: 'c1',
    preset,
    createdAt: 0,
    activeAt: 0,
    rules,
    grants: grants.map((grant) => ({
      ...grant,
      connection: 'Local',
      window: grant.terminalId,
    })),
    takeovers: [],
    recent: { reads: 0, writes: 0 },
    terminals: [],
    timeline: [],
  }
}
const rule = (operation: Permission, decision: Decision, scope = 'obj-1'): Rule => ({
  operation,
  decision,
  scope,
})
const terminal = (access: AutomationAccess | null): AutomationObject => ({
  id: 'obj-1',
  kind: 'terminal',
  name: 'w1',
  lastAt: 0,
  assigned: !!access,
  terminal: {
    terminalId: 'obj-1',
    connection: 'Local',
    window: 'w1',
    access,
    taken: false,
    exclusive: false,
    reads: 0,
    writes: 0,
    lastAt: 0,
  },
})
const canvas: AutomationObject = {
  id: 'obj-1',
  kind: 'canvas',
  name: 'C',
  lastAt: 0,
  assigned: true,
}

test('a terminal selection stays selected under every preset while inherited follows the preset', () => {
  const take = session('view', [], [{ terminalId: 'obj-1', access: 'take' }])
  assert.equal(selectedLevel(take, terminal('take')), 'take')
  assert.equal(inheritedLevel(take, 'terminal'), 'read')
  for (const preset of ['assist', 'auto', 'unsafe'] as const)
    assert.equal(selectedLevel(session(preset), terminal('take')), 'take')
  assert.equal(selectedLevel(session('view'), terminal(null)), 'default')
  assert.equal(
    selectedLevel(session('view', [rule('terminals.read', 'deny')]), terminal('take')),
    'block',
  )
})

test('object selections come only from scoped overrides, never the preset or session-wide rules', () => {
  const arrange = [
    rule('canvases.show', 'allow'),
    ...(
      [
        'canvases.take',
        'canvases.layout',
        'canvases.add',
        'canvases.remove',
        'canvases.rename',
        'canvases.undo',
        'notes.create',
      ] as const
    ).map((operation) => rule(operation, 'allow')),
  ]
  for (const preset of ['view', 'assist', 'auto', 'unsafe'] as const)
    assert.equal(selectedLevel(session(preset, arrange), canvas), 'arrange')
  assert.equal(inheritedLevel(session('view', arrange), 'canvas'), 'view')
  assert.equal(
    selectedLevel(
      session(
        'view',
        arrange.map((item) => ({ ...item, scope: '' })),
      ),
      canvas,
    ),
    'default',
  )
  assert.equal(selectedLevel(session('auto', [rule('canvases.show', 'allow')]), canvas), 'custom')
  assert.equal(selectedLevel(session('assist', [], []), canvas), 'default')
})
