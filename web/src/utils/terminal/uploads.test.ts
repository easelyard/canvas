import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import {
  TerminalUploads,
  composerSteps,
  fileSteps,
  pasteSteps,
  type TerminalUploadState,
} from './uploads.ts'

type Readiness = 'ready' | 'waiting' | 'unavailable'

function fixture(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const terminal = { readiness: 'ready' as Readiness }
  const shown: (TerminalUploadState | undefined)[] = []
  const uploadsIn: { kind: 'file' | 'asset'; name: string; signal: AbortSignal }[] = []
  const uploadsOut: PromiseWithResolvers<string>[] = []
  const pastesIn: { text: string; file: boolean; signal: AbortSignal }[] = []
  const pastesOut: PromiseWithResolvers<void>[] = []
  const progress: ((bytes: number) => void)[] = []
  const uploads: TerminalUploads = new TerminalUploads({
    readiness: () => terminal.readiness,
    unavailableReason: () => 'Unavailable',
    focus() {},
    uploadFile: (file, signal, loaded) => {
      uploadsIn.push({ kind: 'file', name: file.name, signal })
      progress.push(loaded!)
      const result = Promise.withResolvers<string>()
      uploadsOut.push(result)
      signal.addEventListener('abort', () => result.reject(signal.reason))
      return result.promise
    },
    uploadAsset: (assetId, signal) => {
      uploadsIn.push({ kind: 'asset', name: assetId, signal })
      const result = Promise.withResolvers<string>()
      uploadsOut.push(result)
      signal.addEventListener('abort', () => result.reject(signal.reason))
      return result.promise
    },
    paste: (text, file, signal) => {
      pastesIn.push({ text, file, signal })
      const result = Promise.withResolvers<void>()
      pastesOut.push(result)
      signal.addEventListener('abort', () => result.reject(signal.reason))
      return result.promise
    },
    changed: (state) => {
      shown.push(state)
    },
  })
  return {
    terminal,
    uploads,
    uploadsIn,
    uploadsOut,
    pastesIn,
    pastesOut,
    progress,
    /** What the card shows now. */
    now: () => shown.at(-1),
    /** What the card has shown, without repeats. */
    get history() {
      return shown
        .map((state) => state && `${state.name || '-'} ${state.state} ${state.queued ?? ''}`.trim())
        .filter((state, index, all) => state !== all[index - 1])
    },
  }
}
const file = (name: string, content = 'text') => new File([content], name)
const settled = () => new Promise<void>((resolve) => setImmediate(resolve))
const tick = async () => {
  await settled()
  await settled()
}

test('each file is uploaded, then its quoted path is pasted with a trailing space', async (t) => {
  const f = fixture(t)
  f.uploads.enqueue(fileSteps([file('a b.txt'), file("O'neil.log")]))
  assert.deepEqual(
    f.uploadsIn.map(({ kind, name }) => ({ kind, name })),
    [{ kind: 'file', name: 'a b.txt' }],
  )
  assert.equal(f.pastesIn.length, 0)
  assert.equal(f.now()?.state, 'uploading')
  assert.equal(f.now()?.name, 'a b.txt')
  assert.equal(f.now()?.queued, 1)
  assert.equal(f.now()?.total, 4)
  f.progress[0]!(2)
  assert.equal(f.now()?.transferred, 2)
  f.uploadsOut[0]!.resolve('/inbox/a b.txt')
  await tick()
  assert.equal(f.now()?.state, 'pasting')
  assert.equal(f.now()?.total, 0)
  assert.deepEqual(
    f.pastesIn.map(({ text, file }) => ({ text, file })),
    [{ text: "'/inbox/a b.txt' ", file: true }],
  )
  f.pastesOut[0]!.resolve()
  await tick()
  assert.equal(f.uploadsIn[1]?.name, "O'neil.log")
  assert.equal(f.now()?.name, "O'neil.log")
  assert.equal(f.now()?.queued, 0)
  f.uploadsOut[1]!.resolve('/inbox/x')
  await tick()
  assert.equal(f.pastesIn[1]?.text, "'/inbox/x' ")
  f.pastesOut[1]!.resolve()
  await tick()
  assert.equal(f.now(), undefined)
  assert.equal(f.uploads.hasPending, false)
})

test('text and files are separate steps, so skipping a file keeps the text around it', async (t) => {
  const f = fixture(t)
  const files = [file('a.png'), file('b.txt')]
  f.uploads.enqueue(
    pasteSteps(files, [
      'look at ',
      { file: 0, format: 'path' },
      ' and\n',
      { file: 1, format: 'markdown', label: 'b.txt' },
    ]),
  )
  assert.equal(f.pastesIn[0]?.text, 'look at ')
  assert.equal(f.pastesIn[0]?.file, false)
  f.pastesOut[0]!.resolve()
  await tick()
  assert.equal(f.uploadsIn[0]?.name, 'a.png')
  f.uploadsOut[0]!.reject(new Error('disk full'))
  await tick()
  assert.equal(f.now()?.state, 'failed')
  assert.equal(f.now()?.retryable, true)
  assert.equal(f.now()?.error, 'disk full')
  assert.equal(f.pastesIn.length, 1)
  f.uploads.skip()
  await tick()
  assert.equal(f.pastesIn[1]?.text, ' and\n')
  f.pastesOut[1]!.resolve()
  await tick()
  assert.equal(f.uploadsIn[1]?.name, 'b.txt')
  assert.equal(f.pastesIn.length, 2)
  f.uploadsOut[1]!.resolve('/inbox/b.txt')
  await tick()
  assert.equal(f.pastesIn[2]?.text, '[b.txt](/inbox/b.txt)')
  assert.equal(f.pastesIn[2]?.file, true)
  f.pastesOut[2]!.resolve()
  await tick()
  assert.equal(f.now(), undefined)
})

test('a disconnect pauses the step and fails nothing; it resumes when the link returns', async (t) => {
  const f = fixture(t)
  f.uploads.enqueue(fileSteps([file('a.txt')]))
  assert.equal(f.uploadsIn.length, 1)
  f.terminal.readiness = 'waiting'
  f.uploads.next()
  // The request the link interrupted fails; the step waits instead.
  f.uploadsOut[0]!.reject(new Error('network down'))
  await tick()
  assert.equal(f.now()?.state, 'waiting')
  assert.equal(f.uploads.hasPending, true)
  // A second next() while waiting starts nothing.
  f.uploads.next()
  assert.equal(f.uploadsIn.length, 1)
  f.terminal.readiness = 'ready'
  f.uploads.next()
  assert.equal(f.uploadsIn.length, 2)
  f.uploadsOut[1]!.resolve('/inbox/a.txt')
  await tick()
  f.pastesOut[0]!.resolve()
  await tick()
  assert.equal(f.now(), undefined)
})

test('retry repeats only the failed part: a path already returned is pasted, not uploaded again', async (t) => {
  const f = fixture(t)
  f.uploads.enqueue(fileSteps([file('a.txt')]))
  f.uploadsOut[0]!.resolve('/inbox/a.txt')
  await tick()
  assert.equal(f.pastesIn.length, 1)
  f.pastesOut[0]!.reject(new Error('takenOver'))
  await tick()
  assert.equal(f.now()?.state, 'failed')
  assert.equal(f.uploadsIn.length, 1)
  f.uploads.retry()
  await tick()
  assert.equal(f.uploadsIn.length, 1)
  assert.equal(f.pastesIn.length, 2)
  assert.equal(f.pastesIn[1]?.text, "'/inbox/a.txt' ")
  f.pastesOut[1]!.resolve()
  await tick()
  assert.equal(f.now(), undefined)
})

test('retry after a failed upload sends the file again', async (t) => {
  const f = fixture(t)
  f.uploads.enqueue(fileSteps([file('a.txt')]))
  f.uploadsOut[0]!.reject(new Error('Upload failed'))
  await tick()
  assert.equal(f.now()?.state, 'failed')
  f.uploads.retry()
  await tick()
  assert.equal(f.uploadsIn.length, 2)
  f.uploadsOut[1]!.resolve('/inbox/a.txt')
  await tick()
  f.pastesOut[0]!.resolve()
  await tick()
  assert.equal(f.uploads.hasPending, false)
})

test('a stored asset uploads without byte progress and is pasted once it lands', async (t) => {
  const f = fixture(t)
  f.uploads.enqueue(
    composerSteps('\uFFFC0f8fad5b-d9cb-469f-a165-70867728950e\uFFFC', [
      { id: '0f8fad5b-d9cb-469f-a165-70867728950e', filename: 'report.pdf', size: 99 },
    ]),
  )
  assert.equal(f.now()?.name, 'report.pdf')
  assert.equal(f.now()?.total, 0)
  f.uploadsOut[0]!.resolve('/inbox/report.pdf')
  await tick()
  assert.equal(f.pastesIn[0]?.text, "'/inbox/report.pdf' ")
  assert.equal(f.pastesIn[0]?.file, true)
})

test('a composer send reports when its steps drain, and cancellation does not', async (t) => {
  const f = fixture(t)
  const done: boolean[] = []
  f.uploads.enqueue(
    composerSteps('\uFFFC0f8fad5b-d9cb-469f-a165-70867728950e\uFFFC\nnote', [
      { id: '0f8fad5b-d9cb-469f-a165-70867728950e', filename: 'a.txt', size: 3 },
    ]),
    (complete) => done.push(complete),
  )
  assert.deepEqual([...done], [])
  f.uploadsOut[0]!.resolve('/inbox/a.txt')
  await tick()
  f.pastesOut[0]!.resolve()
  await tick()
  assert.deepEqual([...done], [])
  f.pastesOut[1]!.resolve()
  await tick()
  assert.deepEqual([...done], [true])

  f.uploads.enqueue(fileSteps([file('b.txt')]), (complete) => done.push(complete))
  f.uploads.cancel()
  await tick()
  assert.deepEqual([...done], [true, false])
  assert.equal(f.now(), undefined)
})

test('input that cannot be delivered is rejected, and a closed target drops the queue', async (t) => {
  const f = fixture(t)
  f.uploads.enqueue([{ kind: 'text', text: 'x'.repeat(1024 * 1024 + 1) }])
  assert.equal(f.pastesIn.length, 0)
  assert.equal(f.now()?.error, 'Clipboard content is too large. Paste a smaller selection.')
  t.mock.timers.tick(6000)
  assert.equal(f.now(), undefined)

  const folder = file('a.txt') as File & { webkitRelativePath: string }
  Object.defineProperty(folder, 'webkitRelativePath', { value: 'dir/a.txt' })
  f.uploads.enqueue(fileSteps([folder]))
  assert.equal(f.now()?.error, 'Folders are not supported')

  f.uploads.enqueue(fileSteps([file('a.txt')]))
  t.mock.timers.tick(6000)
  f.uploads.invalidate('The upload target is no longer available')
  assert.equal(f.now()?.error, 'The upload target is no longer available')
  assert.equal(f.uploads.hasPending, false)
})

test('files dropped without text paste one quoted path each', () => {
  assert.deepEqual(
    fileSteps([file('a.txt'), file('b.txt')]).map((step) => step.kind),
    ['file', 'file'],
  )
})

test('a waiting step is announced once, even when changing state asks the queue again', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let readiness: Readiness = 'waiting'
  let publications = 0
  const uploads = new TerminalUploads({
    readiness: () => readiness,
    unavailableReason: () => 'Unavailable',
    focus() {},
    uploadFile: async () => '/inbox/a.txt',
    uploadAsset: async () => '/inbox/a.txt',
    paste: async () => {},
    changed: () => {
      publications++
      // The session pulls the next step whenever the card's state changes.
      uploads.next()
    },
  })
  uploads.enqueue(fileSteps([file('a.txt')]))
  assert.equal(publications, 1, 'waiting, announced once even as the card asks again')
  readiness = 'ready'
  uploads.next()
  await settled()
  assert.equal(publications, 4, 'pasting, then nothing left to show')
})
