import test from 'node:test'
import assert from 'node:assert/strict'
import { popupOwner } from './document-focus.ts'

// A minimal tree: elements with ids, parents and aria-controls, as a page with popups drawn at its
// end, outside what opened them. Each document holds its own elements: a card's menu may belong
// to another window.
class Node {
  parentElement: Node | null = null
  ownerDocument!: Document
  readonly id
  readonly controls

  constructor(id = '', controls = '') {
    this.id = id
    this.controls = controls
  }
  closest(selector: string): Node | null {
    assert.equal(selector, '[id]')
    return this.id ? this : (this.parentElement?.closest(selector) ?? null)
  }
  child(node: Node) {
    node.parentElement = this
    return node
  }
}
function page() {
  const all: Node[] = []
  const document = {
    querySelector: (selector: string) => {
      const id = /^\[aria-controls~="(.+)"\]$/.exec(selector)?.[1]
      return all.find((node) => node.controls.split(' ').includes(id ?? '')) ?? null
    },
  } as unknown as Document
  return (id = '', controls = '') => {
    const node = new Node(id, controls)
    node.ownerDocument = document
    all.push(node)
    return node
  }
}
const make = page()
const root = make()
const card = root.child(make('card'))
const trigger = card.child(make('', 'menu'))
const menu = root.child(make('menu'))
const item = menu.child(make())
item.child(make('', 'submenu'))
const submenu = root.child(make('submenu'))
const subitem = submenu.child(make())
const elsewhere = root.child(make('other'))
globalThis.CSS = { escape: (value: string) => value } as typeof CSS

test('focus in a popup stands at the control that opened it, through nested popups', () => {
  const owner = (node: Node) => popupOwner(node as unknown as Element)
  assert.equal(owner(item), trigger, 'a menu item stands at the menu trigger')
  assert.equal(owner(menu), trigger, 'the menu itself too')
  assert.equal(owner(subitem), trigger, 'a submenu item stands at the first trigger')
  assert.equal(owner(trigger), undefined, 'focus outside any popup has no owner')
  assert.equal(owner(elsewhere), undefined, 'an element whose id no control names has none')
  assert.equal(popupOwner(undefined), undefined)
})

test('a popup of another window stands at its own control', () => {
  const other = page()
  const otherRoot = other()
  const otherCard = otherRoot.child(other('card'))
  const otherTrigger = otherCard.child(other('', 'menu'))
  const otherItem = otherRoot.child(other('menu')).child(other())
  assert.equal(popupOwner(otherItem as unknown as Element), otherTrigger)
})
