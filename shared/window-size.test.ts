import test from 'node:test'
import assert from 'node:assert/strict'
import { defaultTerminalCell } from './settings.ts'
import { defaultWindowSize, normalTerminalGrid } from './window-size.ts'

test('a card grid is what fits inside its frame, within the terminal limits', () => {
  const cell = defaultTerminalCell()
  for (const [size, each, reserved, cols, rows] of [
    [defaultWindowSize, cell, 0, 150, 40],
    [defaultWindowSize, cell, 48, 150, 37],
    [{ width: 802, height: 578 }, { width: 8, height: 18 }, 0, 100, 30],
    [{ width: 1, height: 1 }, cell, 0, 2, 1],
    [{ width: 4000, height: 3000 }, { width: 1, height: 1 }, 0, 500, 200],
  ] as const)
    assert.deepEqual(normalTerminalGrid(size, each, reserved), { cols, rows })
})
