import { test } from 'node:test'
import assert from 'node:assert/strict'
import { contentCandidates } from './content-candidates.ts'
import type { ContentPane } from './window-content.ts'
import { cellWidth } from '../server/ghostty/module.ts'

function pane(lines: string[], cwd?: string, id = 'pane'): ContentPane {
  return { id, name: id, ...(cwd ? { cwd } : {}), lines, links: [] }
}
/** The files a scan of `panes` offers, in order. */
const files = (...panes: ContentPane[]) =>
  contentCandidates(panes, cellWidth).panes.flatMap((group) =>
    group.items.flatMap((item) => (item.kind === 'file' ? [item.path] : [])),
  )

test('candidate scan preserves pane cwd, quoted spaces, Unicode, OSC 8 and literal shell characters', () => {
  const first = pane(
    [
      'saved ./out.png and "some dir/图像.png" and `report one.txt`',
      'escaped\\ file.txt ../parent.pdf /tmp/absolute.png,',
      '"/tmp/literal $(command).txt" "file name;still.txt"',
      'https://example.test/docs?q=1#part and (https://example.test/a(b)).',
      './out.png',
    ],
    '/work/one',
    'a',
  )
  first.links = [
    { label: 'Documentation', url: 'https://example.test/docs?q=1#part' },
    { label: 'hidden', url: 'javascript:alert(1)' },
    { label: 'data', url: 'data:text/plain,no' },
  ]
  const scan = contentCandidates(
    [
      first,
      pane(['./out.png', '~/picture.png'], '/work/two', 'b'),
      pane(['relative.txt', '/tmp/ok.txt']),
    ],
    cellWidth,
  )
  assert.equal(scan.truncated, false)
  const paths = scan.panes.map((group) =>
    group.items.filter((item) => item.kind === 'file').map((item) => item.path),
  )
  assert.deepEqual(paths, [
    [
      '/work/one/some dir/图像.png',
      '/work/one/report one.txt',
      '/work/one/out.png',
      '/work/one/escaped file.txt',
      '/work/parent.pdf',
      '/tmp/absolute.png',
      '/tmp/literal $(command).txt',
      '/work/one/file name;still.txt',
    ],
    ['/work/two/out.png', '~/picture.png'],
    [null, '/tmp/ok.txt'],
  ])
  const links = scan.panes.flatMap((group) => group.items).filter((item) => item.kind === 'link')
  assert.equal(links.length, 2)
  assert.equal(links[0]!.label, 'Documentation')
  assert.equal(links[1]!.url, 'https://example.test/a(b)')
  assert.equal(
    new Set(scan.panes.flatMap((group) => group.items.map((item) => item.id))).size,
    scan.panes.flatMap((group) => group.items).length,
  )
})

test('candidate scan reads Windows drive paths and names relative to a Windows folder', () => {
  const lines = [
    'saved C:\\work\\app\\图像.png and D:/build/app.log:12',
    '"C:\\My Files\\a b.txt" src\\main.ts ./out.png',
  ]
  assert.deepEqual(files(pane(lines, 'C:\\work')), [
    'C:/work/app/图像.png',
    'D:/build/app.log:12',
    'C:/My Files/a b.txt',
    'C:/work/src/main.ts',
    'C:/work/out.png',
  ])
})

test('candidate scan bounds results and never joins separate lines or panes', () => {
  assert.deepEqual(
    files(pane(['/tmp/long', 'file.png'], '/a'), pane(['./part', 'two.txt'], '/b')),
    ['/tmp/long', '/a/file.png', '/b/part', '/b/two.txt'],
  )
  const limited = contentCandidates(
    [pane(Array.from({ length: 205 }, (_, i) => `/tmp/${i}.txt`))],
    cellWidth,
  )
  assert.equal(limited.truncated, true)
  assert.equal(limited.panes[0]!.items.length, 200)
})

test('candidate scan ignores prose ratios and retains explicit file references beside OSC 8 targets', () => {
  const content = pane(
    [
      'commit/push status/diff/log 4/5 0/100 @path/to/file @report.txt',
      './report.txt subdir/photo.png',
    ],
    '/work',
  )
  content.links = [
    { label: 'Manual', url: 'https://example.test/manual' },
    { label: 'Image', url: 'file:///tmp/a%20b.png' },
    { label: 'Local', url: 'file://localhost/tmp/local.txt' },
    { label: 'This connection', url: 'file://connection.test/tmp/connection.txt' },
    { label: 'Host is link metadata', url: 'file://other.test/tmp/other.txt' },
    { label: 'Credentials', url: 'file://user:DUMMY_PASSWORD@host/tmp/private.txt' },
    { label: 'UNC', url: 'file:////host/share.txt' },
    { label: 'Invalid path', url: 'file:///tmp/a%00b.txt' },
  ]
  const items = contentCandidates([content], cellWidth).panes[0]!.items
  assert.deepEqual(
    items.filter((item) => item.kind === 'file').map((item) => item.path),
    [
      '/tmp/a b.png',
      '/tmp/local.txt',
      '/tmp/connection.txt',
      '/tmp/other.txt',
      '/work/@path/to/file',
      '/work/@report.txt',
      '/work/report.txt',
      '/work/subdir/photo.png',
    ],
  )
  assert.deepEqual(
    items.filter((item) => item.kind === 'link'),
    [{ id: '1', kind: 'link', label: 'Manual', url: 'https://example.test/manual' }],
  )
})

test('unquoted continuation stops at prose, separators, bullets and independent paths', () => {
  for (const next of [
    '',
    '─────',
    '- app.png',
    '1. app.png',
    'another image.png',
    '/elsewhere/app.png',
    './app.png',
    '@app.png',
    '--flag',
    'https://example.test/app.png',
  ])
    assert(
      !files(pane(['Viewed image /tmp/example/', next, 'app.png'], '/work')).some(
        (path) => path?.startsWith('/tmp/example/') && path !== '/tmp/example/',
      ),
      next,
    )
  for (const [joined, ...panes] of [
    ['/tmp/example/official-app.png', ['Viewed image /tmp/example/official-'], ['app.png']],
    ['/tmp/example/official-app.png', ['Viewed image /tmp/example/official-', '─────', 'app.png']],
    ['/tmp/example/fileapp.png', ['Output /tmp/example/file', 'app.png']],
    ['/work/-app.png', ['the next option -', 'app.png']],
  ] as [string, ...string[][]][])
    assert(!files(...panes.map((lines) => pane(lines, '/work'))).includes(joined), joined)
})

test('wrap reconstruction keeps to the path size and candidate limits', () => {
  assert(
    files(pane([`Viewed image /tmp/${'x'.repeat(8190)}-`, 'app.png'], '/work')).every(
      (path) => path!.length <= 8192,
    ),
  )
  const rows = Array.from({ length: 250 }, (_, index) => [
    `Viewed image /tmp/item-${index}/`,
    'official-',
    'app.png',
  ])
  const result = contentCandidates([pane(rows.flat())], cellWidth)
  assert.equal(result.truncated, true)
  assert(result.panes[0]!.items.length <= 200)
})

test('an oversized path does not consume the budget of a later wrapped path', () => {
  const oversized = [`Viewed image /tmp/${'x'.repeat(70_000)}-`, 'app.png']
  const wrapped = ['Viewed image /tmp/valid/', 'official-', 'app.png']
  assert(files(pane([...oversized, ...wrapped])).includes('/tmp/valid/official-app.png'))
})

test('parenthesized wrap reconstruction stops at pane, paragraph, new-item and size boundaries', () => {
  for (const panes of [
    [['Video (docs/long', '', 'name.mp4)']],
    [['Video (docs/long', '- name.mp4)']],
    [['Video (docs/long', '> ', 'name.mp4)']],
    [['Video (docs/long', 'name.mp4']],
    [['Video (docs/long'], ['name.mp4)']],
  ])
    assert(
      !files(...panes.map((lines) => pane(lines, '/work'))).some((path) =>
        path?.startsWith('/work/docs/long'),
      ),
    )
  assert(
    files(pane([`Video (docs/${'a'.repeat(8190)}`, 'x.mp4)'], '/work')).every(
      (path) => path!.length <= 8192,
    ),
  )
  assert(
    !files(pane(['An explanation (ordinary text', 'with a filename.mp4)'], '/work')).includes(
      '/work/ordinary textwith a filename.mp4',
    ),
  )
})

test('width-based continuation needs a full row, one pane and the rest of one filename', () => {
  const first = 'docs/report.m',
    columns = cellWidth(first),
    row = (lines: string[], columns: number) => ({ ...pane(lines, '/work'), columns })
  assert(files(row([first, 'd'], columns)).includes('/work/docs/report.md'))
  for (const [joined, ...panes] of [
    ['report.md', row([first, 'd'], 80)],
    ['report.md', row([first.padEnd(80, ' '), 'd'], 80)],
    ['report.md', row([first], columns), pane(['d'], '/work', 'right')],
    ['report.mother.md', row([first, 'other.md'], columns)],
    [`report.m${'d'.repeat(33)}`, row([first, 'd'.repeat(33)], columns)],
  ] as [string, ...ContentPane[]][])
    assert(!files(...panes).includes(`/work/docs/${joined}`), joined)
})

test('a wrapped path is read whole from its coloured run within a line', () => {
  const path = '~/workspace/project/dist/2026/11/05/canvas-note-ime-video/sheet-4.png'
  assert(
    files({
      ...pane(['Reading ' + path.slice(0, -20), path.slice(-20)]),
      coloredText: ['Reading ' + path],
    }).includes(path),
  )
})

test('delimiter-heavy text spends the reconstruction budget instead of time', () => {
  const lines = ['('.repeat(8000) + 'word', 'Later (/tmp/unreached/', 'file.png)']
  assert.equal(contentCandidates([pane(lines)], cellWidth).truncated, true)
  assert(!files(pane(lines)).includes('/tmp/unreached/file.png'))
})
