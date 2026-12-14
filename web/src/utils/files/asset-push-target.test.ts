import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveAssetPushAction, type AssetPushContext } from './asset-push-target.ts'

const base: AssetPushContext = {
  assetsEnabled: true,
  notice: { runtimeId: 'runtime-1', windowId: 'win-1', assetId: 'cva_123456789012' },
  maximizedTerminal: null,
  maximizedCard: false,
  selectedTerminal: undefined,
  featurePageOpen: false,
  mobile: false,
  layoutEditing: false,
  panelOpen: false,
  canvasHasTerminal: true,
  terminalCanShowAssets: true,
}

test('ignores asset notices when Assets is disabled or assetId is missing', () => {
  assert.deepEqual(resolveAssetPushAction({ ...base, assetsEnabled: false }), { kind: 'ignore' })
  assert.deepEqual(
    resolveAssetPushAction({ ...base, notice: { runtimeId: 'runtime-1', windowId: 'win-1' } }),
    { kind: 'ignore' },
  )
})

test('opens the terminal dropdown in place when the maximized terminal owns the asset', () => {
  assert.deepEqual(
    resolveAssetPushAction({
      ...base,
      maximizedTerminal: { runtimeId: 'runtime-1', windowId: 'win-1' },
      mobile: true,
      panelOpen: true,
    }),
    {
      kind: 'terminal-dropdown',
      mode: 'maximized',
      runtimeId: 'runtime-1',
      windowId: 'win-1',
      assetId: 'cva_123456789012',
    },
  )
})

test('unmaximizes and opens the global Assets page when a different terminal or card is maximized', () => {
  assert.deepEqual(
    resolveAssetPushAction({
      ...base,
      maximizedTerminal: { runtimeId: 'runtime-1', windowId: 'win-2' },
    }),
    { kind: 'global-page', unmaximize: true, assetId: 'cva_123456789012' },
  )
  assert.deepEqual(
    resolveAssetPushAction({
      ...base,
      maximizedTerminal: { runtimeId: 'runtime-1', windowId: 'win-1' },
      notice: { runtimeId: 'runtime-1', assetId: 'cva_123456789012' },
    }),
    { kind: 'global-page', unmaximize: true, assetId: 'cva_123456789012' },
  )
  assert.deepEqual(resolveAssetPushAction({ ...base, maximizedCard: true }), {
    kind: 'global-page',
    unmaximize: true,
    assetId: 'cva_123456789012',
  })
})

test('falls back to unmaximizing when the matching maximized terminal cannot show Assets', () => {
  assert.deepEqual(
    resolveAssetPushAction({
      ...base,
      maximizedTerminal: { runtimeId: 'runtime-1', windowId: 'win-1' },
      terminalCanShowAssets: false,
    }),
    { kind: 'global-page', unmaximize: true, assetId: 'cva_123456789012' },
  )
})

test('opens the canvas terminal dropdown when that terminal is focused on a desktop canvas', () => {
  assert.deepEqual(
    resolveAssetPushAction({
      ...base,
      selectedTerminal: { runtimeId: 'runtime-1', windowId: 'win-1' },
    }),
    {
      kind: 'terminal-dropdown',
      mode: 'canvas',
      runtimeId: 'runtime-1',
      windowId: 'win-1',
      assetId: 'cva_123456789012',
    },
  )
})

test('opens the global Assets page when the focused terminal is different or not on an interactive canvas', () => {
  const focused = { ...base, selectedTerminal: { runtimeId: 'runtime-1', windowId: 'win-1' } }
  assert.deepEqual(
    resolveAssetPushAction({
      ...base,
      selectedTerminal: { runtimeId: 'runtime-1', windowId: 'win-2' },
    }),
    { kind: 'global-page', unmaximize: false, assetId: 'cva_123456789012' },
  )
  assert.deepEqual(resolveAssetPushAction({ ...focused, featurePageOpen: true }), {
    kind: 'global-page',
    unmaximize: false,
    assetId: 'cva_123456789012',
  })
  assert.deepEqual(resolveAssetPushAction({ ...focused, mobile: true }), {
    kind: 'global-page',
    unmaximize: false,
    assetId: 'cva_123456789012',
  })
  assert.deepEqual(resolveAssetPushAction({ ...focused, layoutEditing: true }), {
    kind: 'global-page',
    unmaximize: false,
    assetId: 'cva_123456789012',
  })
  assert.deepEqual(resolveAssetPushAction({ ...focused, panelOpen: true }), {
    kind: 'global-page',
    unmaximize: false,
    assetId: 'cva_123456789012',
  })
  assert.deepEqual(resolveAssetPushAction({ ...focused, canvasHasTerminal: false }), {
    kind: 'global-page',
    unmaximize: false,
    assetId: 'cva_123456789012',
  })
  assert.deepEqual(resolveAssetPushAction({ ...focused, terminalCanShowAssets: false }), {
    kind: 'global-page',
    unmaximize: false,
    assetId: 'cva_123456789012',
  })
})
