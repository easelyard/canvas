import test from 'node:test'
import assert from 'node:assert/strict'
import { instanceConfiguration, repointedInstance, type CanvasInstance } from './instance-config.ts'

const builtin: CanvasInstance = {
  id: 'builtin',
  name: 'frontend.example',
  base: 'https://frontend.example/',
  builtin: true,
}
const custom = { id: 'custom', name: 'Personal', base: 'https://backend.example/canvas/' }
const savedBuiltin: CanvasInstance = { ...builtin, builtin: true }

test('local builds discover their same-origin default while retaining explicit selections', () => {
  assert.equal(instanceConfiguration([], '', builtin).active, builtin)
  assert.deepEqual(instanceConfiguration([], '', builtin).instances, [builtin])
  assert.equal(instanceConfiguration([savedBuiltin, custom], custom.id, builtin).active, custom)
  assert.equal(instanceConfiguration([savedBuiltin], '', builtin).active, savedBuiltin)
  assert.equal(instanceConfiguration([custom], custom.id, builtin).active, custom)
})
test('a renamed default retains its saved identity and name after a fresh page load', () => {
  const renamed: CanvasInstance = { ...savedBuiltin, name: 'Home' }
  const reloaded = instanceConfiguration([renamed, custom], renamed.id, {
    ...builtin,
    id: 'new-page-default',
  })
  assert.deepEqual(reloaded.instances, [renamed, custom])
  assert.equal(reloaded.active, renamed)
  assert.equal(reloaded.active.builtin, true)
})
test('standalone builds have no endpoint and ignore persisted built-in servers', () => {
  const empty = instanceConfiguration([], '')
  assert.deepEqual(empty.instances, [])
  assert.equal(empty.active.base, '')
  const stale = instanceConfiguration([savedBuiltin], savedBuiltin.id)
  assert.deepEqual(stale.instances, [])
  assert.equal(stale.active.base, '')
  const selected = instanceConfiguration([savedBuiltin, custom], savedBuiltin.id)
  assert.deepEqual(selected.instances, [custom])
  assert.equal(selected.active, custom)
})
test('standalone builds keep explicitly added same-origin servers as editable custom entries', () => {
  const manual = { id: 'manual', name: 'My server', base: builtin.base }
  const configured = instanceConfiguration([savedBuiltin, manual, custom], manual.id)
  assert.deepEqual(configured.instances, [manual, custom])
  assert.equal(configured.active, manual)
  assert.equal(configured.active.builtin, undefined)
  assert.deepEqual(instanceConfiguration([], manual.id).active, { id: '', name: '', base: '' })
})

test('editing the shown address repoints the selected instance, never a default or another one', () => {
  const ytj = { id: 'a', name: 'ytj', base: 'https://old.example/' },
    cctl = { id: 'b', name: 'cctl', base: 'https://cctl.example/' },
    here = { id: 'c', name: 'here', base: 'https://here.example/', builtin: true as const }
  const all = [here, ytj, cctl]
  assert.equal(repointedInstance(all, ytj, 'https://new.example/'), ytj)
  assert.equal(repointedInstance(all, ytj, ytj.base), undefined, 'the same address only connects')
  assert.equal(
    repointedInstance(all, ytj, cctl.base),
    undefined,
    "another instance's address selects it",
  )
  assert.equal(repointedInstance(all, here, 'https://new.example/'), undefined)
  assert.equal(repointedInstance([], ytj, 'https://new.example/'), undefined)
})
