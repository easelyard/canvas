import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  noteClipboard,
  clipboardText,
  parseNoteClipboard,
  loadNoteClipboard,
  terminalNoteClipboard,
  reusedNoteClipboard,
  isAttachment,
} from './note-clipboard.ts'
import { attachmentToken } from '../../../../shared/attachment.ts'
import { t } from '../../plugins/i18n.ts'
import { insertNoteContent, noteDocument, serializeNote } from './note-document.ts'

const id = '11111111-1111-4111-8111-111111111111',
  instance = {
    id: 'i_222222222222',
    base: 'https://connection.example/subpath/',
  }
const asset = {
  id,
  filename: 'image.png',
  mime: 'image/png',
  size: 3,
  hash: 'cdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd',
  createdAt: 0,
}
test('selected note clipboard preserves whitespace and attachment positions without credentials', () => {
  const copied = noteClipboard(
    `First\n${attachmentToken(id)} then ${attachmentToken(id)}\n`,
    [asset],
    instance,
  )
  assert.equal(clipboardText(copied), 'First\nimage.png then image.png\n')
  assert.deepEqual(parseNoteClipboard(JSON.stringify(copied)), copied)
  assert.deepEqual(copied.parts[1], {
    reference: {
      instance: instance.id,
      base: instance.base,
      attachmentId: id,
      hash: asset.hash,
      filename: 'image.png',
    },
    filename: 'image.png',
  })
  assert.throws(() => noteClipboard(attachmentToken(id), [], instance), {
    message: t('fileTransfer.fileMissing'),
  })
})
test('clipboard rejects malformed references, excess files and oversized data', () => {
  for (const value of [
    'invalid',
    '{}',
    '{"parts":[]}',
    '{"parts":[{"reference":null}]}',
    JSON.stringify({ parts: [{ reference: { instance: 'missing' }, filename: 'x' }] }),
    'x'.repeat(1024 * 1024 + 1),
  ])
    assert.equal(parseNoteClipboard(value), undefined)
  const file = noteClipboard(attachmentToken(id), [asset], instance).parts[0]
  assert(typeof file === 'object')
  assert(
    parseNoteClipboard(JSON.stringify({ parts: Array(65).fill(file) })),
    'repeated references do not multiply file uploads',
  )
  const unique = (length: number) =>
    JSON.stringify({
      parts: Array.from({ length }, (_, index) => ({
        ...file,
        reference: {
          ...file.reference,
          attachmentId: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
        },
      })),
    })
  assert.equal(parseNoteClipboard(unique(64))?.parts.length, 64)
  assert.equal(parseNoteClipboard(unique(65)), undefined)
  assert.deepEqual(
    parseNoteClipboard(JSON.stringify({ parts: ['safe'], token: 'DUMMY_TEST_TOKEN' })),
    { parts: ['safe'] },
  )
})
test('connection assets load once with original bytes and preserve repeated inline occurrences', async () => {
  const copied = noteClipboard(
    `A ${attachmentToken(id)} B ${attachmentToken(id)} C`,
    [asset],
    instance,
  )
  const calls: unknown[] = []
  const result = await loadNoteClipboard(copied, async (reference) => {
    calls.push(reference)
    return new File(['png'], 'image.png', { type: 'image/png' })
  })
  assert.equal(calls.length, 1)
  assert.equal(await result.files[0]!.text(), 'png')
  assert.deepEqual(result.parts, [
    'A ',
    { file: 0, format: 'path' },
    ' B ',
    { file: 0, format: 'path' },
    ' C',
  ])
  await assert.rejects(
    loadNoteClipboard(copied, async () => {
      throw new Error('missing')
    }),
    /missing/,
  )
})
test('pending paste fallback replaces only the unchanged original selection and never splits another capsule', () => {
  assert.equal(
    insertNoteContent('before old after', {
      content: attachmentToken(id),
      offset: 7,
      end: 10,
      replaced: 'old',
    }),
    `before ${attachmentToken(id)} after`,
  )
  assert.equal(
    insertNoteContent('before new after', {
      content: 'paste',
      offset: 7,
      end: 10,
      replaced: 'old',
    }),
    'before pastenew after',
  )
  const original = attachmentToken(id)
  const result = insertNoteContent(original, {
    content: 'paste',
    offset: 4,
    end: 7,
    replaced: '111',
  })
  assert.equal(result, `${original}paste`)
  assert.equal(serializeNote(noteDocument(result)), result)
})

test('file-only terminal selections preserve duplicate occurrences as separate file pastes', async () => {
  const note = noteClipboard(`${attachmentToken(id)}${attachmentToken(id)}`, [asset], instance)
  const loaded = await loadNoteClipboard(note, async () => new File(['png'], 'image.png'))
  const paste = terminalNoteClipboard(loaded)
  assert.equal(paste.parts, undefined)
  assert.equal(paste.files.length, 2)
  assert.equal(
    paste.files[0],
    paste.files[1],
    'load original bytes once; upload each explicit occurrence',
  )
  assert.equal(
    terminalNoteClipboard({ ...loaded, parts: ['Text ', ...loaded.parts] }).parts?.length,
    3,
  )
})

test('owned same-endpoint clipboard assets are reused locally with exact text and duplicate occurrences', () => {
  const note = noteClipboard(
    `Before ${attachmentToken(id)}\n${attachmentToken(id)} after`,
    [asset],
    instance,
  )
  assert.deepEqual(reusedNoteClipboard(note, instance.base, [asset]), {
    content: `Before ${attachmentToken(id)}\n${attachmentToken(id)} after`,
    attachments: [asset],
  })
  assert.equal(reusedNoteClipboard(note, 'https://different.example/', [asset]), undefined)
  assert.equal(reusedNoteClipboard(note, instance.base, []), undefined)
  const otherRegistration = {
    parts: note.parts.map((part) =>
      typeof part === 'string'
        ? part
        : {
            ...part,
            reference: { ...part.reference, instance: '33333333-3333-4333-8333-333333333333' },
          },
    ),
  }
  assert(
    reusedNoteClipboard(otherRegistration, instance.base, [asset]),
    'same authenticated endpoint does not duplicate local bytes for another registration',
  )
})

test('a pasted file is told from an attachment already stored, across window realms', () => {
  // A file pasted into a picture-in-picture window is not an instance of the opener's File.
  const pasted = { name: 'clipboard.png', size: 4, type: 'image/png' }
  const stored = {
    id,
    filename: 'clipboard.png',
    size: 4,
    hash: 'a'.repeat(64),
    mime: 'image/png',
    createdAt: 0,
  }
  assert.equal(isAttachment(pasted as unknown as File), false)
  assert.equal(isAttachment(stored as never), true)
})
