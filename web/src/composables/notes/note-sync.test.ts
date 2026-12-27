import { mock, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { effectScope, nextTick, ref } from 'vue'
import { Editor, Node } from '@tiptap/core'
import { Selection } from '@tiptap/pm/state'
import { reconcileText } from '../../../../server/write-order.ts'
import { sectionAt } from '../../../../shared/sections.ts'
import { noteDocument, serializeNote } from '../../utils/notes/note-document.ts'
import { useNoteSync } from './note-sync.ts'

const extensions = [
  Node.create({ name: 'doc', topNode: true, content: 'block+' }),
  Node.create({ name: 'paragraph', content: 'inline*', group: 'block' }),
  Node.create({ name: 'noteDivider', group: 'block' }),
  Node.create({ name: 'text', group: 'inline' }),
]

/** An editor of a note, the owner's text, and what the owner was told. */
function fixture(t: TestContext, stored: string) {
  const document = new Editor({ element: null, extensions, content: noteDocument(stored) })
  const view = { composing: false, dispatch: document.view.dispatch, dom: new EventTarget() }
  view.dom.addEventListener('compositionend', () => {
    view.composing = false
    sync.compositionEnded()
  })
  let editable = true
  const editor = {
    view,
    getJSON: () => document.getJSON(),
    get state() {
      return document.state
    },
    get isEditable() {
      return editable
    },
  } as unknown as Editor
  const content = ref(stored)
  const changes: { text: string; base: string }[] = []
  const scope = effectScope()
  const sync = scope.run(() =>
    useNoteSync(
      () => editor,
      () => content.value,
      (text, base) => {
        changes.push({ text, base })
        content.value = text
      },
    ),
  )!
  document.on('update', sync.changed)
  t.after(() => scope.stop())
  return {
    sync,
    content,
    changes,
    text: () => serializeNote(document.getJSON()),
    /** Type at the end of the first line. */
    type: (text: string) =>
      document.view.dispatch(
        document.state.tr.insertText(text, document.state.doc.firstChild!.nodeSize - 1),
      ),
    caretToEnd: () =>
      document.view.dispatch(document.state.tr.setSelection(Selection.atEnd(document.state.doc))),
    compose(active: boolean) {
      view.composing = active
    },
    hold() {
      editable = false
    },
  }
}

test('typing gives each text with the one before it, and a stored edit enters the document', async (t) => {
  const f = fixture(t, 'A')
  f.type('b')
  f.type('c')
  assert.deepEqual(f.changes, [
    { text: 'Ab', base: 'A' },
    { text: 'Abc', base: 'Ab' },
  ])
  f.content.value = 'Abc\npeer'
  await nextTick()
  assert.equal(f.text(), 'Abc\npeer')
  f.type('d')
  assert.deepEqual(f.changes[2], { text: 'Abcd\npeer', base: 'Abc\npeer' })
})

test('a word composed while a peer writes is based on the text it was typed into', async (t) => {
  mock.timers.enable({ apis: ['setTimeout'] })
  t.after(() => mock.timers.reset())
  const f = fixture(t, 'A')
  f.compose(true)
  f.type('ni')
  f.content.value = 'A\npeer'
  await nextTick()
  assert.equal(f.text(), 'Ani', 'the composition is left alone')
  f.compose(false)
  f.sync.compositionEnded()
  mock.timers.tick(30)
  assert.deepEqual(f.changes, [{ text: 'Ani', base: 'A' }])
  assert.equal(reconcileText('note', 'A', 'Ani', 'A\npeer'), 'Ani\npeer')
})

test('a composition that changed nothing gives way to what a peer wrote meanwhile', async (t) => {
  mock.timers.enable({ apis: ['setTimeout'] })
  t.after(() => mock.timers.reset())
  const f = fixture(t, 'A')
  f.compose(true)
  f.content.value = 'A\npeer'
  await nextTick()
  assert.equal(f.text(), 'A')
  f.compose(false)
  f.sync.compositionEnded()
  mock.timers.tick(30)
  assert.equal(f.text(), 'A\npeer')
  assert.deepEqual(f.changes, [])
})

test('a composition that Android leaves open reaches the owner, and a peer edit then stays', async (t) => {
  mock.timers.enable({ apis: ['setTimeout'] })
  t.after(() => mock.timers.reset())
  const f = fixture(t, 'A')
  f.compose(true)
  f.sync.composing()
  f.type('ni')
  mock.timers.tick(5000)
  f.compose(false)
  mock.timers.tick(100)
  assert.deepEqual(f.changes, [{ text: 'Ani', base: 'A' }])
  f.content.value = 'Ani\npeer'
  await nextTick()
  assert.equal(f.text(), 'Ani\npeer')
})

test('a composition left open with nothing new yields to a peer edit when it ends', async (t) => {
  mock.timers.enable({ apis: ['setTimeout'] })
  t.after(() => mock.timers.reset())
  const f = fixture(t, 'A')
  f.compose(true)
  f.sync.composing()
  f.content.value = 'A\npeer'
  await nextTick()
  assert.equal(f.text(), 'A')
  mock.timers.tick(5000)
  f.compose(false)
  mock.timers.tick(100)
  assert.equal(f.text(), 'A\npeer')
  assert.deepEqual(f.changes, [])
})

test('a sent text leaves at once, also while its last word is composed', async (t) => {
  const f = fixture(t, 'A')
  f.compose(true)
  f.type('ni')
  f.sync.publish()
  f.sync.expectClear(sectionAt('Ani', 0))
  f.content.value = ''
  await nextTick()
  assert.equal(f.text(), '')
  f.type('hao')
  assert.deepEqual(f.changes, [
    { text: 'Ani', base: 'A' },
    { text: 'hao', base: '' },
  ])
})

test('a word composed in one section stays while another is sent', async (t) => {
  mock.timers.enable({ apis: ['setTimeout'] })
  t.after(() => mock.timers.reset())
  const draft = 'A\n\uFFFC---\uFFFC\nB'
  const f = fixture(t, draft)
  f.caretToEnd()
  f.compose(true)
  f.sync.expectClear(sectionAt(draft, 0))
  f.content.value = 'B'
  await nextTick()
  assert.equal(f.text(), draft, 'the composition is left alone')
  f.compose(false)
  f.sync.compositionEnded()
  mock.timers.tick(30)
  assert.equal(f.text(), 'B')
})

test('a word composed on after its text was sent is kept', async (t) => {
  const f = fixture(t, 'A')
  f.compose(true)
  f.type('ni')
  f.sync.publish()
  f.sync.expectClear(sectionAt('Ani', 0))
  f.type('hao')
  f.content.value = ''
  await nextTick()
  assert.equal(f.text(), 'Anihao')
})

test('an editor that is left gives the word it still composes, once', (t) => {
  const f = fixture(t, 'A')
  f.compose(true)
  f.type('ni')
  assert.deepEqual(f.changes, [])
  f.sync.publish()
  f.sync.publish()
  assert.deepEqual(f.changes, [{ text: 'Ani', base: 'A' }])
})

test('a text that a peer stored too is the base of the next one', async (t) => {
  const f = fixture(t, 'A')
  f.compose(true)
  f.type('b')
  f.content.value = 'Ab'
  await nextTick()
  f.compose(false)
  f.sync.publish()
  f.type('c')
  assert.deepEqual(f.changes, [{ text: 'Abc', base: 'Ab' }])
})

test('a read-only editor gives nothing', (t) => {
  const f = fixture(t, 'A')
  f.hold()
  f.type('b')
  f.sync.publish()
  assert.deepEqual(f.changes, [])
})
