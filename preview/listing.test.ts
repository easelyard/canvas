import test from 'node:test'
import assert from 'node:assert/strict'
import { listingPage, type ListingOptions } from './listing.ts'

const options = (forced = false): ListingOptions => ({
  forced,
  icons: { folder: '<svg data-icon="folder"/>', file: '<svg data-icon="file"/>', up: '<svg/>' },
  size: (bytes) => `${bytes} B`,
  time: (at) => `t${at}`,
})

test('a listing names where it is, leads up, and links each entry by its own name', () => {
  const page = listingPage(
    {
      path: 'docs/a b',
      entries: [
        { name: 'deep', folder: true, modified: 9 },
        { name: 'x&y.md', folder: false, size: 3, modified: 7 },
      ],
    },
    options(),
  )
  assert.match(page, /<title>\/docs\/a b\/<\/title>/u)
  assert.match(page, /<a href="\/">\/<\/a><a href="\/docs\/">docs<\/a>/u)
  assert.match(page, /<a href="\/docs\/a%20b\/">a b<\/a>/u)
  assert.match(page, /<a class="up" href="\.\.\/">/u)
  assert.match(
    page,
    /<a class="folder" href="deep\/"><svg data-icon="folder"\/><span>deep\/<\/span>/u,
  )
  assert.match(
    page,
    /<a class="file" href="x%26y\.md"><svg data-icon="file"\/><span>x&#38;y\.md<\/span>/u,
  )
  assert.match(
    page,
    /<span class="size">3 B<\/span><time class="time" datetime="1970-01-01T00:00:00\.007Z">t7<\/time>/u,
  )
  assert.match(page, /href="\/__canvas__\/listing\.css"/u)
})

test('a name is text, never markup, and a column the site does not know is left out', () => {
  const page = listingPage(
    { path: '', entries: [{ name: '<img src=x onerror=alert(1)>', folder: false, size: 1 }] },
    options(),
  )
  assert.doesNotMatch(page, /<img/u)
  assert.match(page, /&#60;img src=x onerror=alert\(1\)&#62;/u)
  assert.doesNotMatch(page, /class="time"/u)
  // The top folder has no way up.
  assert.doesNotMatch(page, /class="up"/u)
})

test('a listing that was asked for keeps asking on its links to folders', () => {
  const page = listingPage(
    {
      path: 'docs',
      entries: [
        { name: 'deep', folder: true },
        { name: 'a.md', folder: false },
      ],
    },
    options(true),
  )
  assert.match(page, /href="deep\/\?force_dir_view=1"/u)
  assert.match(page, /href="a\.md"/u)
  assert.match(page, /href="\.\.\/\?force_dir_view=1"/u)
  assert.match(page, /<a href="\/\?force_dir_view=1">\/<\/a>/u)
})
