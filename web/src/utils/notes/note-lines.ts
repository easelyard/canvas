import { Node, type Editor } from '@tiptap/core'
import { closeHistory } from '@tiptap/pm/history'
import { Plugin, type EditorState } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { divider, markdownLines } from '../../../../shared/sections.ts'
import { noteRange, replaceNoteRange } from './note-editing.ts'
import { noteTask as task } from './note-document.ts'

const marker = '- [ ] '

/** Keep the Markdown in the paragraph so selections, undo, uploads and remote edits share offsets. */
export interface LineOptions {
  label: string
  section?: (position: number, empty: boolean) => Decoration
}

function marks(state: EditorState, { label, section }: LineOptions) {
  const decorations: Decoration[] = []
  const { doc, selection } = state
  const plain = markdownLines()
  let empty = true,
    start = 0,
    end = doc.content.size
  doc.forEach((node, pos) => {
    if (node.type.name === 'noteDivider') {
      if (!section) return
      decorations.push(section(pos, empty))
      empty = true
      if (pos < selection.head) start = pos + node.nodeSize
      else end = Math.min(end, pos)
      return
    }
    if (section && empty && node.textBetween(0, node.content.size, '', '\ufffc').trim())
      empty = false
    const line = node.firstChild?.text ?? ''
    const match = plain(line) && task.exec(line)
    if (!match) return
    const checked = match[1] !== ' '
    const from = pos + 1,
      to = from + marker.length
    if (checked) decorations.push(Decoration.node(pos, pos + node.nodeSize, { class: 'note-done' }))
    if (section && selection.empty && selection.head > from && selection.head < to) return
    decorations.push(
      Decoration.inline(from, to, { class: 'note-task-marker' }),
      Decoration.widget(
        to,
        (view, getPos) => {
          const box = document.createElement('input')
          box.type = 'checkbox'
          box.className = 'note-task'
          box.checked = checked
          box.setAttribute('aria-label', line.slice(marker.length) || label)
          if (!section) {
            box.disabled = true
            return box
          }
          box.onmousedown = (event) => event.preventDefault()
          box.onchange = () => {
            const offset = getPos()
            if (offset === undefined || !view.editable) {
              box.checked = checked
              return
            }
            view.dispatch(
              closeHistory(view.state.tr.insertText(checked ? ' ' : 'x', offset - 3, offset - 2)),
            )
          }
          return box
        },
        { key: label + line, side: -1, stopEvent: () => true },
      ),
    )
  })
  if (section) decorations.push(section(doc.content.size, empty))
  if (start || end < doc.content.size)
    doc.nodesBetween(start, end, (node, pos) => {
      decorations.push(Decoration.node(pos, pos + node.nodeSize, { class: 'note-current-section' }))
      return false
    })
  return DecorationSet.create(doc, decorations)
}

function inCode(state: EditorState) {
  const plain = markdownLines()
  const { $head } = state.selection
  let literal = false
  state.doc.nodesBetween(0, $head.pos, (node) => {
    literal = !plain(node.firstChild?.text ?? '')
    return false
  })
  return literal
}

function insert(editor: Editor, content: string) {
  const { state, view } = editor
  view.dispatch(
    closeHistory(replaceNoteRange(state, { ...noteRange(state), content })).scrollIntoView(),
  )
  view.focus()
  return true
}
export function insertDivider(editor: Editor) {
  const { $from } = editor.state.selection
  return insert(editor, ($from.parentOffset ? '\n' : '') + divider + '\n')
}
export function toggleTask(editor: Editor) {
  const { state, view } = editor
  const { $head } = state.selection
  if (!$head.parent.isTextblock) return false
  const start = $head.start()
  const tr = task.test($head.parent.firstChild?.text ?? '')
    ? state.tr.delete(start, start + marker.length)
    : state.tr.insertText(marker, start, start)
  view.dispatch(closeHistory(tr).scrollIntoView())
  view.focus()
  return true
}
export const NoteDivider = Node.create<LineOptions>({
  name: 'noteDivider',
  group: 'block',
  selectable: false,
  renderHTML() {
    return this.options.section ? ['hr', { hidden: true }] : ['hr']
  },
  addProseMirrorPlugins() {
    return [new Plugin({ props: { decorations: (state) => marks(state, this.options) } })]
  },
  addKeyboardShortcuts() {
    return {
      Enter: () => {
        const { state, view } = this.editor
        const { $head, empty } = state.selection
        if (!empty || !$head.parent.isTextblock || view.composing) return false
        const line = $head.parent.firstChild?.text ?? ''
        if (line !== '---' && !task.test(line)) return false
        if (inCode(state)) return false
        if (line === '---' && $head.parentOffset === 3 && $head.pos === $head.end()) {
          const paragraph = state.schema.nodes.paragraph!.create()
          const tr = state.tr.replaceWith($head.before(), $head.after(), [
            this.type.create(),
            paragraph,
          ])
          view.dispatch(closeHistory(tr).scrollIntoView())
          return true
        }
        if ($head.parentOffset < marker.length || !task.test(line)) return false
        if ($head.parent.content.size === marker.length) return toggleTask(this.editor)
        return insert(this.editor, '\n' + marker)
      },
      Backspace: () => {
        const { empty, $head } = this.editor.state.selection
        return (
          empty &&
          $head.parentOffset === marker.length &&
          task.test($head.parent.firstChild?.text ?? '') &&
          !inCode(this.editor.state) &&
          toggleTask(this.editor)
        )
      },
    }
  },
})
