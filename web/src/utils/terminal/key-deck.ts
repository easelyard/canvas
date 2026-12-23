import { t } from '../../plugins/i18n.ts'
import type { TerminalModifiers } from './terminal-input.ts'

export interface Keycap {
  key: string
  label: string
  /** Drawn instead of the label. */
  symbol?: string
  /** Columns the key takes; one without it. */
  span?: number
}
interface KeyRow {
  name: string
  class: string
  keys: Keycap[]
}

export const modifierKeys: Record<string, keyof TerminalModifiers> = {
  Shift: 'shift',
  ShiftRight: 'shift',
  Control: 'ctrl',
  ControlRight: 'ctrl',
  Alt: 'alt',
  AltRight: 'alt',
  Meta: 'meta',
}

/** Whether a held key repeats, as on a physical keyboard. */
export const repeats = (key: string) =>
  key.length === 1 ||
  key.startsWith('Arrow') ||
  ['Backspace', 'Delete', 'Home', 'End', 'PageUp', 'PageDown'].includes(key)

/** The keys a system keyboard lacks, always at hand above it. */
export const helperKeys = (): Keycap[] => [
  { key: 'Escape', label: 'Esc' },
  { key: 'Tab', label: 'Tab' },
  { key: 'Control', label: 'Ctrl' },
  { key: 'ArrowLeft', label: t('terminal.keyboard.arrowLeft'), symbol: '←' },
  { key: 'ArrowDown', label: t('terminal.keyboard.arrowDown'), symbol: '↓' },
  { key: 'ArrowUp', label: t('terminal.keyboard.arrowUp'), symbol: '↑' },
  { key: 'ArrowRight', label: t('terminal.keyboard.arrowRight'), symbol: '→' },
]

const characters = (text: string): Keycap[] =>
  [...text].map((key) => ({ key, label: key.toUpperCase() }))

/** The built-in keyboard, a row at a time. */
export const deckRows = (): KeyRow[] => [
  {
    name: t('terminal.keyboard.functions'),
    class: 'mobile-key-functions',
    keys: Array.from({ length: 12 }, (_, index) => ({
      key: `F${index + 1}`,
      label: `F${index + 1}`,
    })),
  },
  {
    name: t('terminal.keyboard.numbers'),
    class: 'mobile-key-standard',
    keys: [...characters('`1234567890-='), { key: 'Backspace', label: 'Backspace', symbol: '⌫' }],
  },
  {
    name: 'QWERTY',
    class: 'mobile-key-standard',
    keys: [{ key: 'Tab', label: 'Tab', symbol: '⇥' }, ...characters('qwertyuiop[]\\')],
  },
  {
    name: 'ASDF',
    class: 'mobile-key-standard',
    keys: [
      { key: 'CapsLock', label: 'Caps Lock', symbol: 'Caps' },
      ...characters("asdfghjkl;'"),
      { key: 'Enter', label: 'Enter', symbol: '↵', span: 2 },
    ],
  },
  {
    name: 'ZXCV',
    class: 'mobile-key-standard',
    keys: [
      { key: 'Shift', label: 'Shift', symbol: '⇧', span: 2 },
      ...characters('zxcvbnm,./'),
      { key: 'ShiftRight', label: t('terminal.keyboard.rightShift'), symbol: '⇧', span: 2 },
    ],
  },
  {
    name: t('terminal.keyboard.modifiers'),
    class: 'mobile-key-standard mobile-key-bottom',
    keys: [
      { key: 'Control', label: 'Ctrl' },
      { key: 'Meta', label: 'Meta', symbol: '⊞' },
      { key: 'Alt', label: 'Alt' },
      { key: ' ', label: 'Space', symbol: '', span: 3 },
      { key: 'AltRight', label: t('terminal.keyboard.rightAlt'), symbol: 'Alt' },
      { key: 'ControlRight', label: t('terminal.keyboard.rightCtrl'), symbol: 'Ctrl' },
      { key: 'PageUp', label: 'Page Up', symbol: 'Pg↑' },
      { key: 'PageDown', label: 'Page Down', symbol: 'Pg↓' },
      { key: 'Home', label: 'Home', symbol: '↤' },
      { key: 'End', label: 'End', symbol: '↦' },
      { key: 'Insert', label: 'Insert', symbol: 'Ins' },
      { key: 'Delete', label: 'Delete', symbol: 'Del' },
    ],
  },
]
