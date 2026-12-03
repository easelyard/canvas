import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// Every limit in the settings dialogs is the one compact number control. A bare UInputNumber
// takes the touch layout's text-entry size on a phone, which made its field twice the height of
// the other row controls and its box the loudest thing in the dialog. A new numeric setting goes
// through SettingNumber.
const root = fileURLToPath(new URL('.', import.meta.url))
const read = (name: string) => readFileSync(path.join(root, name), 'utf8')

test('settings numbers share one compact control', () => {
  const control = read('SettingNumber.vue')
  assert.match(control, /:increment="false"/)
  assert.match(control, /:decrement="false"/)
  assert.match(control, /text-sm\/4/)
  for (const name of readdirSync(root)) {
    if (!name.endsWith('.vue') || name === 'SettingNumber.vue') continue
    assert.doesNotMatch(
      read(name),
      /['"]@nuxt\/ui\/components\/InputNumber\.vue['"]/,
      `${name}: a settings number belongs to SettingNumber`,
    )
  }
})
