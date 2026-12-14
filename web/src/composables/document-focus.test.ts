import test from 'node:test'
import assert from 'node:assert/strict'
import { popupOwner } from './document-focus.ts'

// A minimal tree: elements with ids, parents and aria-controls, as a page with popups drawn at its
// end, outside what opened them.
class Node {
  parentElement: Node | null = null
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
const page = new Node()
const card = page.child(new Node('card'))
const trigger = card.child(new Node('', 'menu'))
const menu = page.child(new Node('menu'))
const item = menu.child(new Node())
const submenuTrigger = item.child(new Node('', 'submenu'))
const submenu = page.child(new Node('submenu'))
const subitem = submenu.child(new Node())
const elsewhere = page.child(new Node('other'))
const all = [page, card, trigger, menu, item, submenuTrigger, submenu, subitem, elsewhere]
globalThis.document = {
  querySelector: (selector: string) => {
    const id = /^\[aria-controls~="(.+)"\]$/.exec(selector)?.[1]
    return all.find((node) => node.controls.split(' ').includes(id ?? '')) ?? null
  },
} as unknown as Document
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
