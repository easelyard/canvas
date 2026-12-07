import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// A window's actions live in one list (useWindowActions) that its card and its row in Connections
// both show. Building one of them again elsewhere is how the row once lost Do not disturb and Human
// only; this keeps each action defined in that one place.
const root = fileURLToPath(new URL('../..', import.meta.url))
const sources = readdirSync(root, { recursive: true, encoding: 'utf8' })
  .filter((name) => /\.(vue|ts)$/u.test(name) && !name.endsWith('.test.ts'))
  .map((name) => ({ name, source: readFileSync(path.join(root, name), 'utf8') }))

const owner = 'composables/workspace/window-actions.ts'
/** The labels only a window's own action may use: each names one action of the shared list. */
const windowActionLabels = [
  "t('app.renameWindow')",
  "t('app.closeWindow')",
  "t('terminal.action.doNotDisturb')",
  "t('automation.keepExclusive')",
  "t('panels.scan.title')",
]

test('a window action is defined once, in the list its card and its row share', () => {
  const elsewhere = sources
    .filter(({ name }) => name !== owner)
    .flatMap(({ name, source }) =>
      windowActionLabels
        // A label that only titles a dialog or a page is not a menu item.
        .filter((label) => source.includes(`label: ${label}`))
        .map((label) => `${name}: ${label}`),
    )
  assert.deepEqual(elsewhere, [], 'build window actions through useWindowActions')
  const users = sources
    .filter(({ source }) => source.includes('useWindowActions('))
    .map(({ name }) => name)
    .sort()
  assert.deepEqual(users, [
    'components/terminal/TerminalNode.vue',
    'components/workspace/WindowActionsMenu.vue',
    owner,
  ])
})
