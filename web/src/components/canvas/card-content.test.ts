import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from 'vue/compiler-sfc'

// Everything on a card follows one of two rules, each kept in one place. A card body is a
// CardContent: picked by a click inside or through its layer, the wheel and keys its own only then,
// or by a wheel rule of its own. A control is v-card-control: a press, drag or double-click on it
// acts there alone. Bodies and controls wired by hand drifted apart and lost scrolling or dragged
// their card more than once, so these tests read every template for a hand-wired copy.
const root = fileURLToPath(new URL('../..', import.meta.url))
const components = readdirSync(root, { recursive: true, encoding: 'utf8' })
  .filter((name) => name.endsWith('.vue'))
  .map((name) => ({ name, connection: readFileSync(path.join(root, name), 'utf8') }))

// The template AST as compiler-core shapes it; the kinds are its NodeTypes.
interface Prop {
  type: number
  name: string
  arg?: { content: string }
  exp?: { content: string }
  value?: { content: string }
  modifiers?: Array<{ content: string }>
}
interface Node {
  type: number
  tag?: string
  props?: Prop[]
  children?: Node[]
}
const ELEMENT = 1,
  ATTRIBUTE = 6

/** Every element of a template, with whether it sits in a popover's `#content` slot. */
function* elements(connection: string): Generator<{ node: Node; popover: boolean }> {
  const tree = parse(connection).descriptor.template?.ast as Node | undefined
  const walk = function* (
    node: Node,
    popover: boolean,
  ): Generator<{ node: Node; popover: boolean }> {
    for (const child of node.children ?? []) {
      if (child.type !== ELEMENT) continue
      const inside =
        popover ||
        (child.tag === 'template' &&
          !!child.props?.some((prop) => prop.name === 'slot' && prop.arg?.content === 'content'))
      yield { node: child, popover: inside }
      yield* walk(child, inside)
    }
  }
  if (tree) yield* walk(tree, false)
}
const describe = (name: string, node: Node) =>
  `${name}: <${node.tag} ${(node.props ?? []).map((prop) => (prop.type === ATTRIBUTE ? prop.name : `${prop.name}:${prop.arg?.content ?? ''}`)).join(' ')}>`

test('card bodies come from CardContent, not from hand wiring', () => {
  const marks = /(?<![\w-])(card-content(-activate)?|nodrag|nopan|nowheel)(?![\w-])/
  const handWired = components
    .filter(({ name }) => path.basename(name) !== 'CardContent.vue')
    .flatMap(({ name, connection }) =>
      [...elements(connection)]
        .filter(({ node }) =>
          node.props?.some(
            (prop) =>
              (prop.name === 'class' && marks.test(prop.value?.content ?? '')) ||
              (prop.arg?.content === 'class' && marks.test(prop.exp?.content ?? '')) ||
              [prop.name, prop.arg?.content].includes('data-content-active'),
          ),
        )
        .map(({ node }) => describe(name, node)),
    )
  assert.deepEqual(handWired, [])
})

test('card controls take the canvas rule from v-card-control, not from hand wiring', () => {
  // A popover's content is not on the card, and neither is the app's debug toolbar: they may keep a
  // press to themselves for reasons of their own.
  const offCard = new Set([path.join('components', 'settings', 'ViewportDiagnostics.vue')])
  const handWired = components
    .filter(({ name }) => !offCard.has(name))
    .flatMap(({ name, connection }) =>
      [...elements(connection)]
        .filter(({ node, popover }) =>
          node.props?.some(
            (prop) =>
              prop.name === 'on' &&
              prop.modifiers?.some((modifier) => modifier.content === 'stop') &&
              (['mousedown', 'touchstart', 'dblclick', 'wheel'].includes(prop.arg?.content ?? '') ||
                (prop.arg?.content === 'pointerdown' && !popover)),
          ),
        )
        .map(({ node }) => describe(name, node)),
    )
  assert.deepEqual(handWired, [])
})
