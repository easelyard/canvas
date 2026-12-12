import { test } from 'node:test'
import assert from 'node:assert/strict'
import { contentCandidates } from './content-candidates.ts'
import type { ContentPane } from './window-content.ts'
import { cellWidth } from '../server/ghostty/module.ts'

function pane(lines: string[], cwd?: string, id = 'pane'): ContentPane {
  return { id, name: id, ...(cwd ? { cwd } : {}), lines, links: [] }
}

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

test('candidate scan bounds results and never guesses joins between supplied lines or panes', () => {
  const scan = contentCandidates(
    [pane(['/tmp/long', 'file.png'], '/a'), pane(['./part', 'two.txt'], '/b')],
    cellWidth,
  )
  assert(
    !scan.panes
      .flatMap((group) => group.items)
      .some((item) => item.kind === 'file' && item.path?.includes('longfile')),
  )
  assert.deepEqual(
    scan.panes[1]!.items.filter((item) => item.kind === 'file').map((item) => item.path),
    ['/b/part', '/b/two.txt'],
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
  const paths = (lines: string[], other?: string[]) =>
    contentCandidates(
      [pane(lines, '/work'), ...(other ? [pane(other, '/work', 'other')] : [])],
      cellWidth,
    ).panes.flatMap((pane) =>
      pane.items.flatMap((item) => (item.kind === 'file' ? [item.path] : [])),
    )
  for (const next of [
    '',
    '─────',
    '---',
    '- app.png',
    '+ app.png',
    '• app.png',
    '1. app.png',
    'another image.png',
    '/elsewhere/app.png',
    './app.png',
    '../app.png',
    '~/app.png',
    '@app.png',
    '--flag',
    'https://example.test/app.png',
  ]) {
    assert(
      !paths(['Viewed image /tmp/example/', next, 'app.png']).some(
        (path) => path?.startsWith('/tmp/example/') && path !== '/tmp/example/',
      ),
      next,
    )
  }
  assert(
    !paths(['Viewed image /tmp/example/official-'], ['app.png']).includes(
      '/tmp/example/official-app.png',
    ),
    'pane boundaries stop wrapping',
  )
  assert(
    !paths(['Output /tmp/example/file', 'app.png']).includes('/tmp/example/fileapp.png'),
    'ordinary hard lines lack a wrapping cue',
  )
  assert(
    !paths(['the next option -', 'app.png']).includes('/work/-app.png'),
    'prose hyphens never become path prefixes',
  )
  assert(
    !paths(['Viewed image /tmp/example/official-', '─────', 'app.png']).includes(
      '/tmp/example/official-app.png',
    ),
    'a drawn separator is not silently removed',
  )
})

test('unquoted wrap reconstruction shares the existing path size and candidate budgets', () => {
  const groups = [pane(['Viewed image /tmp/' + 'x'.repeat(8190) + '-', 'app.png'], '/work')]
  assert(
    !contentCandidates(groups, cellWidth)
      .panes.flatMap((pane) => pane.items)
      .some((item) => item.kind === 'file' && item.path && item.path.length > 8192),
  )
  const rows = Array.from({ length: 250 }, (_, index) => [
    `Viewed image /tmp/item-${index}/`,
    'official-',
    'app.png',
  ]).flat()
  const result = contentCandidates([pane(rows)], cellWidth)
  assert.equal(result.truncated, true)
  assert(result.panes.flatMap((pane) => pane.items).length <= 200)
})

test('an oversized initial path does not consume the budget of a later valid wrapped path', () => {
  const result = contentCandidates(
    [
      pane([
        `Viewed image /tmp/${'x'.repeat(70_000)}-`,
        'app.png',
        'Viewed image /tmp/valid/',
        'official-',
        'app.png',
      ]),
    ],
    cellWidth,
  )
  assert(
    result.panes
      .flatMap((pane) => pane.items)
      .some((item) => item.kind === 'file' && item.path === '/tmp/valid/official-app.png'),
  )
  assert.equal(result.truncated, false)
})

test('parenthesized wrap reconstruction stops at pane, paragraph, new-item and size boundaries', () => {
  const paths = (lines: string[], nextPane?: string[]) =>
    contentCandidates(
      [pane(lines, '/work'), ...(nextPane ? [pane(nextPane, '/work', 'other')] : [])],
      cellWidth,
    ).panes.flatMap((group) =>
      group.items.flatMap((item) => (item.kind === 'file' ? [item.path] : [])),
    )
  for (const lines of [
    ['Video (docs/long', '', 'name.mp4)'],
    ['Video (docs/long', '- name.mp4)'],
    ['Video (docs/long', '> ', 'name.mp4)'],
    ['Video (docs/long', 'name.mp4'],
  ])
    assert(!paths(lines).some((path) => path?.startsWith('/work/docs/long')))
  assert(
    !paths(['Video (docs/long'], ['name.mp4)']).some((path) => path?.startsWith('/work/docs/long')),
  )
  assert(
    !paths([`Video (docs/${'a'.repeat(8190)}`, 'x.mp4)']).some(
      (path) => path && path.length > 8192,
    ),
  )
  assert(
    !paths(['An explanation (ordinary text', 'with a filename.mp4)']).includes(
      '/work/ordinary textwith a filename.mp4',
    ),
  )
})

test('width-based continuation remains bounded by pane, distinct filenames and scan capacity', () => {
  const first = 'docs/report.m'
  const paths = (groups: ContentPane[]) =>
    contentCandidates(groups, cellWidth).panes.flatMap((group) =>
      group.items.flatMap((item) => (item.kind === 'file' ? [item.path] : [])),
    )
  assert(
    !paths([{ ...pane([first, 'd'], '/work'), columns: 80 }]).includes('/work/docs/report.md'),
    'short hard lines never join',
  )
  assert(
    !paths([{ ...pane([first.padEnd(80, ' '), 'd'], '/work'), columns: 80 }]).includes(
      '/work/docs/report.md',
    ),
    'cell padding is not content reaching the edge',
  )
  assert(
    !paths([
      { ...pane([first], '/work', 'left'), columns: cellWidth(first) },
      pane(['d'], '/work', 'right'),
    ]).includes('/work/docs/report.md'),
    'panes never join',
  )
  assert(
    !paths([{ ...pane([first, 'other.md'], '/work'), columns: cellWidth(first) }]).includes(
      '/work/docs/report.mother.md',
    ),
    'another complete filename is not a continuation',
  )
  const overlong = 'd'.repeat(33)
  assert(
    !paths([{ ...pane([first, overlong], '/work'), columns: cellWidth(first) }]).includes(
      `/work/${first}${overlong}`,
    ),
    'continuation length is bounded',
  )
  const capped = contentCandidates(
    [
      {
        ...pane([...Array.from({ length: 200 }, (_, i) => `/tmp/${i}.md`), first, 'd'], '/work'),
        columns: cellWidth(first),
      },
    ],
    cellWidth,
  )
  assert.equal(capped.panes.flatMap((group) => group.items).length, 200)
  assert.equal(capped.truncated, true)
})

test('colored inline paths share token extraction instead of requiring a path-only color run', () => {
  const path = '~/workspace/project/dist/2026/11/05/canvas-note-ime-video/sheet-4.png'
  const content = {
    ...pane(['Reading ' + path.slice(0, -20), path.slice(-20)]),
    coloredText: ['Reading ' + path],
  }
  assert(
    contentCandidates([content], cellWidth)
      .panes.flatMap((pane) => pane.items)
      .some((item) => item.kind === 'file' && item.path === path),
  )
})

test('path seed discovery shares the reconstruction budget on delimiter-heavy text', () => {
  const result = contentCandidates(
    [pane(['('.repeat(8000) + 'word', 'Later (/tmp/unreached/', 'file.png)'])],
    cellWidth,
  )
  assert.equal(result.truncated, true)
  assert(
    !result.panes
      .flatMap((pane) => pane.items)
      .some((item) => item.kind === 'file' && item.path === '/tmp/unreached/file.png'),
  )
})
