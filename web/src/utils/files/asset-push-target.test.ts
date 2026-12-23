import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveAssetPushAction, type AssetPushContext } from './asset-push-target.ts'

const assetId = 'cva_123456789012',
  own = 'win-1',
  other = 'win-2'
const base: AssetPushContext = {
  assetsEnabled: true,
  notice: { terminalId: own, assetId },
  maximizedCard: false,
  featurePageOpen: false,
  mobile: false,
  layoutEditing: false,
  panelOpen: false,
  canvasHasTerminal: true,
  terminalCanShowAssets: true,
}
const resolve = (context: Partial<AssetPushContext>) =>
  resolveAssetPushAction({ ...base, ...context })
const page = { kind: 'global-page', assetId }

test('a push without an Asset to show, or with Assets off, does nothing', () => {
  assert.deepEqual(resolve({ assetsEnabled: false }), { kind: 'ignore' })
  assert.deepEqual(resolve({ notice: { terminalId: own } }), { kind: 'ignore' })
})

test('a push opens in its own terminal while that terminal is maximized or focused', () => {
  const dropdown = { kind: 'terminal-dropdown', terminalId: own, assetId }
  assert.deepEqual(resolve({ maximizedTerminal: own, mobile: true, panelOpen: true }), {
    ...dropdown,
    mode: 'maximized',
  })
  assert.deepEqual(resolve({ selectedTerminal: own }), { ...dropdown, mode: 'canvas' })
})

test('any other maximized view gives way to the Assets page', () => {
  for (const context of [
    { maximizedTerminal: other },
    { maximizedTerminal: own, notice: { assetId } },
    { maximizedTerminal: own, terminalCanShowAssets: false },
    { maximizedCard: true, selectedTerminal: own },
    { maximizedTerminal: other, selectedTerminal: own },
  ])
    assert.deepEqual(resolve(context), page, JSON.stringify(context))
})

test('the Assets page opens when no interactive canvas shows the focused terminal', () => {
  for (const context of [
    { selectedTerminal: other },
    { featurePageOpen: true },
    { mobile: true },
    { layoutEditing: true },
    { panelOpen: true },
    { canvasHasTerminal: false },
    { terminalCanShowAssets: false },
  ])
    assert.deepEqual(resolve({ selectedTerminal: own, ...context }), page, JSON.stringify(context))
})
