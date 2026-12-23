import { render, type AppContext, type VNode } from 'vue'

const hosts = new WeakMap<Node, HTMLElement>()

/**
 * Render a component as one element for a ProseMirror decoration. Tiptap's own renderer takes the
 * app context from the editor, which has none yet when its first decorations are drawn.
 */
export function mountWidget(node: VNode, appContext: AppContext): HTMLElement {
  const host = document.createElement('div')
  node.appContext = appContext
  render(node, host)
  const element = host.firstElementChild as HTMLElement
  hosts.set(element, host)
  return element
}
export function destroyWidget(element: Node) {
  const host = hosts.get(element)
  if (host) render(null, host)
}
