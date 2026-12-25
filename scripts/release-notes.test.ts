import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildNotes,
  distTag,
  isPrerelease,
  parseLog,
  splitMessage,
  type Commit,
} from './release-notes.ts'

const commit = (hash: string, subject: string, body = '', trailers: string[] = []): Commit => ({
  hash: hash.padEnd(40, '0'),
  message: [subject, body, trailers.join('\n')].filter(Boolean).join('\n\n') + '\n',
})

test('git log records split into hash and message', () => {
  const log = '\x1eabc\x00feat: one\n\nbody\n\x1edef\x00fix: two\n'
  assert.deepEqual(parseLog(log), [
    { hash: 'abc', message: 'feat: one\n\nbody\n' },
    { hash: 'def', message: 'fix: two\n' },
  ])
})

test('trailers are read only from the last paragraph', () => {
  const message =
    'fix: a thing\n\nBody line.\n\nStill body.\n\nChangelog: full\nReviewed-by: Someone\n'
  assert.deepEqual(splitMessage(message), {
    subject: 'fix: a thing',
    body: 'Body line.\n\nStill body.',
    trailers: [
      ['Changelog', 'full'],
      ['Reviewed-by', 'Someone'],
    ],
  })
  assert.deepEqual(splitMessage('fix: a thing\n\nChangelog:\tbrief\n').trailers, [
    ['Changelog', 'brief'],
  ])
  assert.deepEqual(splitMessage('fix: a thing\n\nNote that Changelog: brief is only text.\n'), {
    subject: 'fix: a thing',
    body: 'Note that Changelog: brief is only text.',
    trailers: [],
  })
})

test('a Changelog trailer turns the commit into one sectioned entry', () => {
  const notes = buildNotes([
    commit('1', 'fix: stop dropping uploads on Windows', '', ['Changelog: brief']),
    commit('2', 'feat(assets): add batch import', '', ['Changelog: brief']),
    commit('3', 'refactor: simplify connection setup', '', ['Changelog: brief']),
    commit('4', 'chore: tidy scripts'),
    commit('5', 'fix: no trailer here'),
  ])
  assert.equal(
    notes,
    [
      '## Added',
      '',
      '- Add batch import',
      '',
      '## Changed',
      '',
      '- Simplify connection setup',
      '',
      '## Fixed',
      '',
      '- Stop dropping uploads on Windows',
      '',
    ].join('\n'),
  )
})

test('full entries keep the body indented under the bullet', () => {
  const notes = buildNotes([
    commit(
      '1',
      'feat: whiteboard previews',
      'Preview sites in Assets.\n\nUses an isolated runtime.',
      ['Changelog: full'],
    ),
    commit('2', 'fix: short one', '', ['Changelog: full']),
  ])
  assert.match(
    notes,
    /- Whiteboard previews\n\n  Preview sites in Assets\.\n\n  Uses an isolated runtime\.\n/,
  )
  assert.match(notes, /- Short one\n/)
})

test('replaces drops an earlier entry and keeps the replacing commit', () => {
  const a = commit('aaaaaaa', 'feat: old wording', '', ['Changelog: brief'])
  const b = commit('bbbbbbb', 'feat: better wording', '', ['Changelog: brief replaces aaaaaaa'])
  const c = commit('ccccccc', 'fix: tweak', '', ['Changelog: brief replaces bbbbbbb'])
  const notes = buildNotes([a, b, c])
  assert.match(notes, /- Tweak/)
  assert.doesNotMatch(notes, /wording/)
  const later = commit('ddddddd', 'feat: newer', '', ['Changelog: brief replaces ccccccc'])
  const chained = buildNotes([a, b, c, later])
  assert.match(chained, /- Newer/)
  assert.doesNotMatch(chained, /wording|Tweak/)
})

test('one commit can replace several earlier entries', () => {
  const notes = buildNotes([
    commit('aaaaaaa', 'feat: first try', '', ['Changelog: brief']),
    commit('bbbbbbb', 'fix: a bug no release had', '', ['Changelog: brief']),
    commit('ccccccc', 'feat: unrelated', '', ['Changelog: brief']),
    commit('ddddddd', 'feat: new format and features', 'Leads with the new format.', [
      'Changelog: full replaces aaaaaaa bbbbbbb',
    ]),
  ])
  assert.match(notes, /- New format and features\n\n  Leads with the new format\./)
  assert.doesNotMatch(notes, /first try|no release had/)
  assert.match(notes, /- Unrelated/)
})

test('replaces a commit without an entry is a no-op', () => {
  const plain = commit('aaaaaaa', 'chore: plain')
  const replacing = commit('bbbbbbb', 'fix: new', '', ['Changelog: brief replaces aaaaaaa'])
  assert.match(buildNotes([plain, replacing]), /- New/)
})

test('invalid trailers fail the build', () => {
  assert.throws(() => buildNotes([commit('1', 'fix: x', '', ['Changelog: none'])]), /brief\|full/)
  assert.throws(
    () => buildNotes([commit('1', 'fix: x', '', ['Changelog: brief', 'Changelog: full'])]),
    /more than one Changelog trailer/,
  )
  assert.throws(
    () => buildNotes([commit('1', 'just a message', '', ['Changelog: brief'])]),
    /conventional type/,
  )
})

test('replaces must name one earlier commit in the range', () => {
  const a = commit('aaaaaaa', 'feat: a', '', ['Changelog: brief'])
  const b = commit('bbbbbbb', 'feat: b', '', ['Changelog: brief replaces bbbbbbb'])
  assert.throws(() => buildNotes([a, b]), /replaces bbbbbbb: no earlier commit/)
  const c = commit('ccccccc', 'feat: c', '', ['Changelog: brief replaces 1234567'])
  assert.throws(() => buildNotes([a, c]), /replaces 1234567: no earlier commit/)
  const d = commit('abc00000', 'feat: d', '', ['Changelog: brief'])
  const e = commit('abc00001', 'feat: e', '', ['Changelog: brief'])
  const f = commit('ffffff0', 'feat: f', '', ['Changelog: brief replaces abc0000'])
  assert.throws(() => buildNotes([d, e, f]), /replaces abc0000: ambiguous/)
  const g = commit('ddddddd', 'feat: g', '', ['Changelog: brief replaces aaaaaaa 1234567'])
  assert.throws(() => buildNotes([a, g]), /replaces 1234567: no earlier commit/)
  assert.throws(
    () => buildNotes([commit('1', 'fix: x', '', ['Changelog: brief replaces aaaaaaa,bbbbbbb'])]),
    /brief\|full/,
  )
})

test('a range without entries says so', () => {
  assert.equal(buildNotes([commit('1', 'chore: plain')]), 'No user-facing changes.\n')
})

test('GitHub releases before 1.0.0 and with a pre-release suffix are pre-releases', () => {
  assert.equal(isPrerelease('v1.2.3'), false)
  assert.equal(isPrerelease('v1.2.3-rc.1'), true)
  assert.equal(isPrerelease('v0.10.0'), true)
  assert.equal(isPrerelease('v0.10.0-beta'), true)
  assert.throws(() => isPrerelease('v01.2.3'), /not a release tag/)
  assert.throws(() => isPrerelease('1.2.3'), /not a release tag/)
})

test('npm dist-tags follow semver pre-release suffixes, not the 0.x series', () => {
  assert.equal(distTag('v0.10.0'), 'latest')
  assert.equal(distTag('v0.10.0-beta'), 'next')
  assert.equal(distTag('v1.2.3'), 'latest')
  assert.equal(distTag('v1.2.3-rc.1'), 'next')
  assert.throws(() => distTag('1.2.3'), /not a release tag/)
})
