import { hash, randomBytes } from 'node:crypto'
import { z } from 'zod'
import { newId } from '../../../shared/ids.ts'
import type { Operation } from '../../../shared/operations.ts'
import { markdownLines } from '../../../shared/sections.ts'
import { defaultNoteLayout, noteNodeSchema } from '../../model.ts'
import { edited } from '../edits.ts'
import { conflict, missing } from '../refused.ts'
import {
  belowCards,
  canvasOf,
  ending,
  manage,
  type OperationRequest,
  type OperationSpec,
} from './spec.ts'

const version = (text: string) => hash('sha256', text).slice(0, 16)

function noteOf({ store, target }: OperationRequest) {
  const note = store.canvases.note(target)
  if (!note) throw missing()
  return note
}

/** The note the request names, still as the session last read it. */
function unchanged(request: OperationRequest) {
  const note = noteOf(request)
  if (request.args.version !== version(note.content)) throw conflict()
  return note
}

/** Replaces the note's text; the session can undo it while nobody changes it again. */
function write({ store, edits, session, target }: OperationRequest, after: string) {
  const note = store.canvases.note(target)!
  if (note.content !== after) {
    // Saved first: a text that is refused leaves the note's last change to be undone.
    store.canvases.saveNote({ ...note, content: after })
    const change = edits.start(session, 'note', target, false)
    change.note = { before: change.note?.before ?? note.content, after }
    edited(change)
  }
  return { id: target, version: version(after) }
}

export const notes = {
  'notes.ls': {
    target: 'none',
    run: ({ store }) => ({
      notes: store.canvases.notes().map(({ id, title, color }) => ({ id, name: title, color })),
    }),
  },
  'notes.read': {
    target: 'note',
    heldCovers: true,
    reads: true,
    run(request) {
      const { id, title, content } = noteOf(request)
      return {
        id,
        name: title,
        content,
        version: version(content),
        attachments: request.store.contents
          .attachments(id)
          .map(({ id, filename, size }) => ({ id, filename, size })),
      }
    },
  },
  'notes.create': {
    target: 'optional-canvas',
    managePermission: 'notes.manage',
    label: ({ store, target, args }) =>
      (target && canvasOf(store, target).name) || String(args.name || 'notes.create'),
    check({ edits, session, target }) {
      if (target) edits.held(session, 'canvas', target)
    },
    run(request) {
      const { store, edits, session, target, args, managed } = request
      const canvas = target ? canvasOf(store, target) : undefined
      const note = noteNodeSchema.parse({
        id: newId('note', randomBytes(12)),
        ...defaultNoteLayout,
        title: args.name,
        content: args.text,
        y: belowCards(canvas),
      })
      const { id, title: name } = note
      if (canvas) {
        const { nodes } = store.canvases.createNoteCard(canvas, note)
        edited(edits.held(session, 'canvas', target), nodes.at(-1))
      } else store.canvases.saveNote(note)
      if (managed) manage(request, 'notes.create', id)
      request.made = { id, name }
      return { id, name, version: version(note.content) }
    },
  },
  'notes.append': {
    target: 'note',
    heldCovers: true,
    run(request) {
      const { content } = noteOf(request)
      const text = z.string().min(1).parse(request.args.text)
      return write(request, (content && !content.endsWith('\n') ? content + '\n' : content) + text)
    },
  },
  'notes.check': {
    target: 'note',
    heldCovers: true,
    check: unchanged,
    run(request) {
      const { args } = request
      const line = z.number().int().positive().parse(args.line) - 1
      const checked = z.boolean().parse(args.checked)
      const lines = noteOf(request).content.split('\n')
      const markdown = lines.slice(0, line + 1).map(markdownLines())
      if (!/^- \[[ xX]\] /u.test(lines[line] ?? '') || !markdown.at(-1)) throw conflict('todo')
      lines[line] = (checked ? '- [x] ' : '- [ ] ') + lines[line]!.slice(6)
      return write(request, lines.join('\n'))
    },
  },
  'notes.edit': {
    target: 'note',
    heldCovers: true,
    check(request) {
      const { edits, session, target, args } = request
      const { content } = unchanged(request)
      // Replacing all of it needs the note held; replacing a part of it does not.
      if (args.find === undefined || args.find === content) edits.held(session, 'note', target)
    },
    run(request) {
      const { args } = request
      const { content } = noteOf(request)
      const text = z.string().parse(args.text)
      if (args.find === undefined) return write(request, text)
      const find = z.string().min(1).parse(args.find)
      const index = content.indexOf(find)
      if (index < 0) throw conflict('no-match')
      if (content.lastIndexOf(find) !== index) throw conflict('ambiguous')
      return write(
        request,
        content.replace(find, () => text),
      )
    },
  },
  'notes.take': {
    target: 'note',
    run(request) {
      const { id } = noteOf(request)
      request.edits.start(request.session, 'note', id, true)
      return { id }
    },
  },
  'notes.release': ending('note', 'release'),
  'notes.undo': ending('note', 'undo'),
} satisfies Partial<Record<Operation, OperationSpec>>
