import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MAX_CHECKED_PATHS } from '../../../../../shared/window-content.ts'
import { cellWidth } from '../../../../../server/ghostty/module.ts'
import { scanPanes } from './scan.ts'
import type { ContentPane } from './screen.ts'

const pane = (content: Partial<ContentPane>): ContentPane => ({
  id: 'pane',
  name: 'pane',
  cwd: '/work',
  columns: 120,
  lines: [],
  coloured: [],
  links: [],
  ...content,
})
/** What a scan shows of `panes` on a machine that holds only `files`, named from `/work`. */
const scan = (panes: Array<Partial<ContentPane>>, files: string[]) => {
  const held = new Set(
    files.map((file) => (/^(?:[/~]|[A-Z]:)/u.test(file) ? file : `/work/${file}`)),
  )
  return scanPanes(panes.map(pane), cellWidth, async (candidates) =>
    candidates.map((paths) => paths.find((path) => held.has(path)) ?? null),
  )
}
async function shownFiles(content: Partial<ContentPane>, files: string[]) {
  const { panes } = await scan([content], files)
  return panes.flatMap(({ items }) =>
    items.flatMap((item) => (item.kind === 'file' ? [item.path.replace(/^\/work\//u, '')] : [])),
  )
}

const longName = `${'long-'.repeat(28)}演示（完整）.mp4`
const hanging = '    file:///work/tour/legacy-dialogs/mobile-connection.png'
/** Rows of at most `columns` cells, as a program fills them. */
function hardWrap(text: string, columns: number) {
  const rows = ['']
  for (const character of text)
    if (cellWidth(rows.at(-1)! + character) > columns) rows.push(character)
    else rows[rows.length - 1] += character
  return rows
}
/** `files` are what the connection holds; all of them are shown unless `shown` says which. */
const wraps: Array<
  Partial<ContentPane> & { name: string; files: string[]; shown?: string[]; edge?: boolean }
> = [
  {
    name: 'full-width text that reaches the pane edge',
    lines: ['  dist/运维产品功能说明_机器场景.m', '  d'],
    edge: true,
    files: ['dist/运维产品功能说明_机器场景.md'],
  },
  {
    name: 'slash and hyphen ends, never dropping the hyphen',
    lines: ['Viewed image /work/', 'dist/demo/official-', 'app.png'],
    files: ['dist/demo/official-app.png', 'dist/demo/officialapp.png'],
    shown: ['dist/demo/official-app.png'],
  },
  {
    name: 'brackets inside names',
    lines: ['captures(1)/set[2]/', '选图（最终）/official-', '(app)[3].png'],
    files: ['captures(1)/set[2]/选图（最终）/official-(app)[3].png'],
  },
  {
    name: 'parenthesized paths after other parentheses',
    lines: ['  • 教学视频（2分53秒） (dist/查询', '    与统计_演示.mp4)'],
    files: ['dist/查询与统计_演示.mp4'],
  },
  {
    name: 'balanced half-width and full-width parentheses',
    lines: ['视频（docs/报告(最终).mp4）', '[Video](docs/报告(第二版（完', '  整）).mp4)'],
    files: ['docs/报告(最终).mp4', 'docs/报告(第二版（完整）).mp4'],
  },
  {
    name: 'many rows',
    lines: hardWrap(`Video (docs/${longName})`, 16),
    files: [`docs/${longName}`],
  },
  {
    name: 'spaces in a Markdown destination',
    lines: ['> [Video](docs/video demo.', '>   mp4)'],
    files: ['docs/video demo.mp4', 'docs/videodemo.mp4'],
    shown: ['docs/video demo.mp4'],
  },
  {
    name: 'Markdown decoration',
    lines: ['> **docs/加粗说明.m', '> d**'],
    edge: true,
    files: ['docs/加粗说明.md'],
  },
  {
    name: 'application indentation short of the edge',
    lines: ['  adb install -r /work/lite-cli', '                 ent/app-v3.0.1.apk'],
    columns: 120,
    files: ['lite-client/app-v3.0.1.apk'],
  },
  {
    name: 'a versioned name in a table cell, with a note after it',
    lines: ['file │ 路径: client-v3.0.1', '     │ -lite(1).apk (2.1 MB, ready)'],
    columns: 120,
    files: ['client-v3.0.1-lite(1).apk'],
  },
  {
    name: 'a file URL under a hanging indent',
    lines: [hanging.slice(0, 40), '    ' + hanging.slice(40)],
    columns: 40,
    files: ['tour/legacy-dialogs/mobile-connection.png'],
  },
  {
    name: 'one file for two readings of the break',
    lines: ['Image (docs/real', ' name.png)'],
    files: ['docs/real name.png'],
  },
  {
    name: 'both files when both readings of the break exist',
    lines: ['Image (docs/real', ' name.png)'],
    files: ['docs/real name.png', 'docs/realname.png'],
  },
  {
    name: 'nothing when the joined path does not exist',
    lines: ['Viewed image /work/', 'official-', 'app.png'],
    files: ['officialapp.png'],
    shown: [],
  },
  {
    name: 'a Windows path broken after its backslash',
    lines: ['Saved C:\\work\\app\\', 'report.md'],
    columns: 22,
    files: ['C:/work/app/report.md'],
  },
  {
    name: 'its closing bracket from the next row',
    lines: ['[Result](src/a.test.ts', ') is ready'],
    edge: true,
    files: ['src/a.test.ts'],
  },
  {
    name: 'no separate files',
    lines: ['  report.md', '  other.md'],
    columns: 120,
    files: ['report.md', 'other.md', 'report.mdother.md'],
    shown: ['report.md', 'other.md'],
  },
]
for (const { name, files, shown = files, edge, ...content } of wraps)
  test(`a wrapped path joins ${name}`, async () => {
    if (edge) content.columns = cellWidth(content.lines![0]!)
    assert.deepEqual((await shownFiles(content, files)).sort(), shown.toSorted())
  })

test('an @ reference names the literal file first, then the file without the @', async () => {
  assert.deepEqual(
    await shownFiles({ lines: ['@docs/file.md @report.md @README @missing.md a@example.test'] }, [
      'docs/file.md',
      '@report.md',
      'report.md',
      'README',
    ]),
    ['docs/file.md', '@report.md', 'README'],
  )
})

test('file URLs ignore hosts and fragments, decode names and shed surrounding punctuation', async () => {
  const encoded = encodeURIComponent('带 空格.txt')
  assert.deepEqual(
    await shownFiles(
      {
        lines: [
          `看这里（file:///work/${encoded}）， 以及 file://localhost/work/code.ts#L10。`,
          '[report](FILE:///work/report.txt), file:///work/code.ts:12:3',
          'file:///work/%E0%A4%A file:relative.txt file://',
        ],
        links: [
          { label: 'Linked', url: 'file://other-host/work/linked%20name.md#L1' },
          { label: 'Not a reference', url: 'file:///work/@code.ts' },
        ],
      },
      ['linked name.md', '带 空格.txt', 'code.ts', 'report.txt'],
    ),
    ['linked name.md', '带 空格.txt', 'code.ts', 'report.txt'],
  )
})

test("a scan reads quotes, escapes, home, Unicode and Windows names from each pane's folder", async () => {
  assert.deepEqual(
    await shownFiles(
      {
        lines: [
          'saved ./out.png and "some dir/图像.png" and `report one.txt`',
          'escaped\\ file.txt ../parent.pdf /tmp/absolute.png, "/tmp/literal $(command).txt"',
          '~/picture.png ~\\notes.txt ./out.png src/bin/run',
          'src/main.ts:12:3 src/log.ts(4,2): --config=app.json D:/build/app.log:12',
        ],
      },
      [
        'out.png',
        'some dir/图像.png',
        'report one.txt',
        'escaped file.txt',
        '/parent.pdf',
        '/tmp/absolute.png',
        '/tmp/literal $(command).txt',
        '~/picture.png',
        '~/notes.txt',
        'src/bin/run',
        'src/main.ts',
        'src/log.ts',
        'app.json',
        'D:/build/app.log',
      ],
    ),
    [
      'out.png',
      'some dir/图像.png',
      'report one.txt',
      'escaped file.txt',
      '/parent.pdf',
      '/tmp/absolute.png',
      '/tmp/literal $(command).txt',
      '~/picture.png',
      '~/notes.txt',
      'src/bin/run',
      'src/main.ts',
      'src/log.ts',
      'app.json',
      'D:/build/app.log',
    ],
  )
  const lines = ['"C:\\My Files\\a b.txt" src\\main.ts ./out.png']
  assert.deepEqual(
    await shownFiles({ cwd: 'C:\\work', lines }, [
      'C:/My Files/a b.txt',
      'C:/work/src/main.ts',
      'C:/work/out.png',
    ]),
    ['C:/My Files/a b.txt', 'C:/work/src/main.ts', 'C:/work/out.png'],
  )
  const { panes } = await scan(
    [
      { id: 'a', lines: ['./out.png'] },
      { id: 'b', cwd: '/two', lines: ['./out.png'] },
      { id: 'c', cwd: undefined, lines: ['./out.png /tmp/ok.txt'] },
    ],
    ['out.png', '/two/out.png', '/tmp/ok.txt'],
  )
  assert.deepEqual(
    panes.map(({ id, items }) => [id, ...items.map((item) => item.kind === 'file' && item.path)]),
    [
      ['a', '/work/out.png'],
      ['b', '/two/out.png'],
      ['c', '/tmp/ok.txt'],
    ],
  )
})

test('names stay apart across panes, new items, rules and paragraphs', async () => {
  for (const next of [
    '',
    '─────',
    '- app.png',
    '1. app.png',
    '/elsewhere/app.png',
    './app.png',
    '@app.png',
    '--flag',
    'https://example.test/app.png',
  ])
    assert.deepEqual(
      await shownFiles({ lines: ['Viewed image /tmp/example/', next, 'app.png'] }, [
        '/tmp/example/app.png',
      ]),
      [],
      next,
    )
  const { panes } = await scan(
    [{ lines: ['Video (docs/long'] }, { lines: ['name.mp4)'] }],
    ['docs/longname.mp4'],
  )
  assert.deepEqual(panes, [])
})

test('web addresses are links, and separate ones stay apart', async () => {
  const address = `https://example.test/${'long-url-'.repeat(8)}page`
  const urls = async (content: Partial<ContentPane>) =>
    (await scan([content], [])).panes.flatMap(({ items }) =>
      items.flatMap((item) => (item.kind === 'link' ? [[item.label, item.url]] : [])),
    )
  // The terminal's own wraps are whole lines here; any other row ends its address.
  assert.deepEqual(await urls({ columns: 40, lines: [address] }), [[address, address]])
  const [one, two] = ['https://example.test/one', 'https://example.test/two']
  for (const lines of [
    [one, two],
    [`│ Docs │ ${one} │`, `│ Repo │ ${two} │`],
  ])
    assert.deepEqual(await urls({ columns: one.length, lines }), [
      [one, one],
      [two, two],
    ])
  assert.deepEqual(
    await urls({
      lines: ['https://example.test/docs and (https://example.test/a(b)).'],
      links: [
        { label: 'Documentation', url: 'https://example.test/docs' },
        { label: 'hidden', url: 'javascript:alert(1)' },
        { label: 'data', url: 'data:text/plain,no' },
        {
          label: 'credentials',
          url: `https://${['user', 'pw'].join(':')}@example.test/`,
        },
      ],
    }),
    [
      ['Documentation', 'https://example.test/docs'],
      ['https://example.test/a(b)', 'https://example.test/a(b)'],
    ],
  )
})

test('a failed check keeps the links and marks the scan incomplete', async () => {
  const lines = ['./report.txt', 'https://example.test/download']
  const failed = await scanPanes([pane({ lines })], cellWidth, async () => {
    throw new Error('Connection unavailable')
  })
  assert.equal(failed.incomplete, true)
  assert.deepEqual(
    failed.panes[0]!.items.map((item) => item.kind),
    ['link'],
  )
})

test('a scan over its limit asks about whole names before joined ones, and says so', async () => {
  const lines = Array.from({ length: MAX_CHECKED_PATHS / 2 }, (_, i) => `src/dir${i}/run`)
  let asked: string[] = []
  const { truncated, panes } = await scanPanes(
    [pane({ lines, columns: 14 })],
    cellWidth,
    (paths) => {
      asked = paths.flat()
      return Promise.resolve(paths.map(([path]) => (path === '/work/src/dir499/run' ? path : null)))
    },
  )
  assert.equal(truncated, true)
  assert(asked.length <= MAX_CHECKED_PATHS)
  assert.equal(panes[0]!.items.length, 1)
})

test('only the written name sheds its line number, never the folder it is in', async () => {
  const lines = ['src/a.ts:12:3 src/b.ts:1:// a comment']
  for (const cwd of ['/work/site.com(copy)', '/work/run-10:30', '/work/x.tar#1'])
    assert.deepEqual(
      (await scan([{ cwd, lines }], [`${cwd}/src/a.ts`, `${cwd}/src/b.ts`, '/work/x.tar'])).panes
        .flatMap(({ items }) => items)
        .map((item) => item.kind === 'file' && item.path),
      [`${cwd}/src/a.ts`, `${cwd}/src/b.ts`],
    )
  const shown = ['/work/site.com(copy)/src/a.ts:12:3', '', 'run:1/b.ts:3']
  assert.deepEqual(await shownFiles({ lines: shown }, ['site.com(copy)/src/a.ts', 'run:1/b.ts']), [
    'site.com(copy)/src/a.ts',
    'run:1/b.ts',
  ])
})

test('an inch mark opens no quote, and a label may precede a name with spaces', async () => {
  const lines = [
    'The 5" disk, then "my docs/a b.md" ok',
    '',
    'Wrote: docs/my file.md',
    '',
    'read(f"data/my file.csv")',
  ]
  const files = ['my docs/a b.md', 'docs/my file.md', 'data/my file.csv']
  assert.deepEqual(await shownFiles({ lines }, files), files)
})

test('screens full of brackets, quotes and addresses stay cheap and hide nothing', async () => {
  const cells = 60_000
  for (const hostile of ['(', '(a)', `"'\``, '│a/', 'https://)', ')'].map((text) =>
    text.repeat(cells / text.length),
  )) {
    const lines = [...hostile.match(/.{1,400}/gu)!, '', 'https://' + hostile, '', './end.txt']
    const began = performance.now()
    assert.deepEqual(await shownFiles({ columns: 400, lines }, ['end.txt']), ['end.txt'])
    assert(performance.now() - began < 5000, hostile.slice(0, 9))
  }
})
