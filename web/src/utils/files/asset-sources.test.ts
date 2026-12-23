import assert from 'node:assert/strict'
import { test } from 'node:test'
import { t } from '../../plugins/i18n.ts'
import { readAssetSources } from './asset-sources.ts'

type Entry = { name: string; isFile: boolean; isDirectory: boolean } & Record<string, unknown>
const file = (name: string, body = name): Entry => ({
  name,
  isFile: true,
  isDirectory: false,
  file: (resolve: (value: File) => void) => resolve(new File([body], name)),
})
/** A directory whose reader hands its entries over in batches of two, as browsers do. */
const folder = (name: string, children: Entry[]): Entry => ({
  name,
  isFile: false,
  isDirectory: true,
  createReader: () => {
    const batches = [children.slice(0, 2), children.slice(2), []]
    return { readEntries: (resolve: (batch: Entry[]) => void) => resolve(batches.shift() ?? []) }
  },
})
/** A drop as the browser presents it: items with optional filesystem entries, and its files. */
const drop = (items: Array<{ entry?: Entry | null; file?: File | null }>, files: File[] = []) =>
  ({
    types: ['Files'],
    files,
    items: items.map((item) => ({
      kind: 'file',
      webkitGetAsEntry: () => item.entry ?? null,
      getAsFile: () => item.file ?? null,
    })),
  }) as unknown as DataTransfer
const paths = async (data: Parameters<typeof readAssetSources>[0]) =>
  (await readAssetSources(data)).map((connection) => connection.path)

test('dropped folders become trees named from the folder, in name order', async () => {
  const site = folder('site', [file('b.css'), folder('img', [file('logo.svg')]), file('a.html')])
  assert.deepEqual(await paths(drop([{ entry: site }, { entry: file('notes.md') }])), [
    'site/a.html',
    'site/b.css',
    'site/img/logo.svg',
    'notes.md',
  ])
})

test('a drop without filesystem entries uses its files, or each item file when it lists none', async () => {
  const one = new File(['1'], 'one.txt'),
    two = new File(['2'], 'two.txt')
  assert.deepEqual(await paths(drop([{ file: one }, { file: two }], [one, two])), [
    'one.txt',
    'two.txt',
  ])
  assert.deepEqual(await paths(drop([{ file: one }])), ['one.txt'])
})

test('a drop that cannot be read whole is refused rather than uploaded in part', async () => {
  const one = new File(['1'], 'one.txt')
  await assert.rejects(readAssetSources(drop([{ file: one }, { file: null }])), {
    message: t('assets.unreadable'),
  })
  await assert.rejects(readAssetSources(drop([{ file: null }])), {
    message: t('assets.unreadable'),
  })
})

test('chosen files keep a chosen folder’s relative paths', async () => {
  const nested = new File(['x'], 'page.html')
  Object.defineProperty(nested, 'webkitRelativePath', { value: 'site/page.html' })
  assert.deepEqual(await paths([nested, new File(['y'], 'loose.txt')]), [
    'site/page.html',
    'loose.txt',
  ])
})
