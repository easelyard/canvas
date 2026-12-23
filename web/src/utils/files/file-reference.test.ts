import { test } from 'node:test'
import assert from 'node:assert/strict'
import { t } from '../../plugins/i18n.ts'
import { parseFileReference, readReferencedFile, type FileSourceAccess } from './file-reference.ts'

const connection = { base: 'https://connection.example/prefix/', token: 'DUMMY_SOURCE_TOKEN' }
const reference = {
  instance: 'i_111111111111',
  base: connection.base,
  attachmentId: '11111111-1111-4111-8111-111111111111',
  hash: 'abababababababababababababababababababababababababababababababab',
  filename: 'report 1.txt',
}
function response(body: BlobPart = new Uint8Array([0, 255, 10, 13])) {
  return new Response(body as BodyInit, {
    headers: {
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': "inline; filename*=UTF-8''%E5%9B%BE%E7%89%87.bin",
    },
  })
}

test('a reference only preserves valid browser and file metadata', () => {
  assert.deepEqual(parseFileReference({ ...reference, url: 'https://ignored.example' }), reference)
  for (const broken of [
    { ...reference, instance: '11111111-1111-4111-8111-111111111111' },
    { ...reference, instance: 'https://unknown.example' },
    { ...reference, attachmentId: 'cva_222222222222' },
    { ...reference, hash: undefined },
    'reference',
    null,
    undefined,
  ])
    assert.equal(parseFileReference(broken), undefined)
})

test('explicit cross-instance reads use only connection credentials and preserve bytes, filename and MIME', async () => {
  const requested: Array<{ url: string; init: RequestInit }> = []
  const file = await readReferencedFile(
    reference,
    (id) => (id === reference.instance ? connection : undefined),
    new AbortController().signal,
    async (url, init) => {
      requested.push({ url: String(url), init: init! })
      return response()
    },
  )
  assert.equal(requested.length, 1)
  assert.equal(requested[0]!.url, `${connection.base}api/blobs/${reference.hash}/report%201.txt`)
  assert.deepEqual(requested[0]!.init.headers, { Authorization: `Bearer ${connection.token}` })
  assert.equal(requested[0]!.init.credentials, 'omit')
  assert.equal(requested[0]!.init.redirect, 'error')
  assert.equal(file.name, '图片.bin')
  assert.equal(file.type, 'application/octet-stream')
  assert.deepEqual(new Uint8Array(await file.arrayBuffer()), new Uint8Array([0, 255, 10, 13]))
})

test('unknown or signed-out connections fail without probing or falling back to the current instance', async () => {
  let calls = 0
  const request = async () => {
    calls++
    return response()
  }
  for (const [access, reason] of [
    [undefined, 'sourceMissing'],
    [{ ...connection, token: '' }, 'loginRequired'],
  ] as const) {
    await assert.rejects(
      readReferencedFile(reference, () => access, new AbortController().signal, request),
      { message: t(`fileTransfer.${reason}`) },
    )
  }
  assert.equal(calls, 0)
  await assert.rejects(
    readReferencedFile(
      reference,
      () => ({ ...connection, base: 'https://edited.example/' }),
      new AbortController().signal,
      request,
    ),
    { message: t('fileTransfer.sourceChanged') },
  )
  assert.equal(
    calls,
    0,
    'editing a copied connection cannot redirect its stored reference to another backend',
  )
  for (const [status, reason] of [
    [401, 'loginRequired'],
    [403, 'loginRequired'],
    [404, 'fileMissing'],
    [500, 'failed'],
  ] as const) {
    await assert.rejects(
      readReferencedFile(
        reference,
        () => connection,
        new AbortController().signal,
        async () => new Response(null, { status }),
      ),
      { message: t(`fileTransfer.${reason}`) },
    )
  }
  await assert.rejects(
    readReferencedFile(
      reference,
      () => connection,
      new AbortController().signal,
      async () => {
        throw new TypeError('Failed to fetch')
      },
    ),
    { message: t('fileTransfer.failed') },
  )
})

test('connection edits, logout and a target switch discard file bytes before upload', async () => {
  for (const next of [
    undefined,
    { ...connection, base: 'https://other.example/' },
    { ...connection, token: 'changed' },
  ]) {
    let access: FileSourceAccess | undefined = connection
    await assert.rejects(
      readReferencedFile(
        reference,
        () => access,
        new AbortController().signal,
        async () => {
          const result = response()
          result.blob = async () => {
            access = next
            return new Blob(['original'])
          }
          return result
        },
      ),
      { message: t('fileTransfer.sourceChanged') },
    )
  }
  const controller = new AbortController()
  await assert.rejects(
    readReferencedFile(
      reference,
      () => connection,
      controller.signal,
      async () => {
        controller.abort()
        return response()
      },
    ),
    { name: 'AbortError' },
  )
})
