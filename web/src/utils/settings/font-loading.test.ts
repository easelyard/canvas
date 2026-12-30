import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { createFontLoader, type FontLoadProgress } from './font-loading.ts'
import { fontChain, type ResolvedFont } from './font-catalog.ts'

class Face {
  status: FontFaceLoadStatus = 'unloaded'
  calls = 0
  readonly family
  readonly style
  readonly weight
  private complete

  constructor(
    family: string,
    style: string,
    weight: string,
    complete: () => Promise<void> = async () => {},
  ) {
    this.family = family
    this.style = style
    this.weight = weight
    this.complete = complete
  }
  load(): Promise<FontFace> {
    this.calls++
    this.status = 'loading'
    return this.complete().then(
      () => {
        this.status = 'loaded'
        return this as unknown as FontFace
      },
      (error) => {
        this.status = 'error'
        throw error
      },
    )
  }
}
const chain = fontChain({
  stack: [{ family: 'Maple Mono NF CN' }, { family: 'Cascadia Code PL' }, { family: 'monospace' }],
  ligatures: false,
})
function oneFace(font: ResolvedFont): ResolvedFont {
  return { ...font, bundled: { ...font.bundled!, faces: font.bundled!.faces.slice(0, 1) } }
}
const url = (file: string) => `/assets/${file.replaceAll('/', '-')}-A1b2C3d4.woff2`
const timeoutError = () => new Error('timeout')
const instantFetch: typeof fetch = async () => new Response(new Uint8Array([1, 2, 3, 4]))

test('a failed face retries alone; successful faces are reused and added atomically', async () => {
  const primary = chain[0]!
  const fonts = new Set<FontFace>()
  const created: { source: string; face: Face }[] = []
  const revoked: string[] = []
  let objectId = 0
  const loader = createFontLoader({
    fonts: fonts as unknown as FontFaceSet,
    url,
    timeoutError,
    fetch: instantFetch,
    createObjectURL: () => `blob:test-${++objectId}`,
    revokeObjectURL: (value) => {
      revoked.push(value)
    },
    createFace: (family, source, descriptors) => {
      const face = new Face(
        family,
        descriptors.style!,
        descriptors.weight!,
        created.length === 1
          ? async () => {
              throw new Error('temporary failure')
            }
          : undefined,
      )
      created.push({ source, face })
      return face as unknown as FontFace
    },
  })
  await assert.rejects(loader.load(primary), /temporary failure/)
  assert.equal(loader.available(primary), false)
  // Atomic add: none of the 3 succeeded faces are exposed until all 4 succeed.
  assert.equal(fonts.size, 0)
  assert.equal(created.length, 4)
  assert.equal(revoked.length, 4)
  await loader.load(primary)
  assert.equal(loader.available(primary), true)
  assert.equal(fonts.size, 4)
  assert.equal(created.length, 5)
  assert.equal(revoked.length, 5)
  assert(created.every(({ face }) => face.calls === 1))
  await loader.load(primary)
  assert.equal(created.length, 5)
})

test('streams all faces in parallel, notifies onDownload, and deduplicates in-flight downloads by file', async () => {
  const primary = chain[0]!
  let active = 0
  let maxActive = 0
  const fetchedUrls: string[] = []
  const downloadedUrls: string[] = []
  const progressEvents: FontLoadProgress[] = []

  const loader = createFontLoader({
    fonts: new Set() as unknown as FontFaceSet,
    url,
    timeoutError,
    createObjectURL: () => 'blob:mock',
    revokeObjectURL: () => {},
    onDownload: (sourceUrl) => downloadedUrls.push(sourceUrl),
    fetch: async (input) => {
      fetchedUrls.push(String(input))
      active++
      maxActive = Math.max(maxActive, active)
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          controller.enqueue(new Uint8Array(1000))
          await setImmediate()
          controller.enqueue(new Uint8Array(2000))
          controller.close()
          active--
        },
      })
      return new Response(stream)
    },
    createFace: (family, _source, descriptors) =>
      new Face(family, descriptors.style!, descriptors.weight!) as unknown as FontFace,
  })

  // Load both primary and an alias with the same files concurrently.
  const alias: ResolvedFont = { ...primary, family: `${primary.family} @1.02` }
  await Promise.all([loader.load(primary, (p) => progressEvents.push(p)), loader.load(alias)])

  assert.equal(maxActive, 4)
  // Deduplicated by source.file while in-flight: at most 4 downloads for the 4 files.
  assert.equal(fetchedUrls.length, 4)
  assert.equal(downloadedUrls.length, 4)
  assert.equal(loader.available(primary), true)
  assert.equal(loader.available(alias), true)
  assert(progressEvents.length >= 2)
  const first = progressEvents[0]!
  const last = progressEvents.at(-1)!
  assert.equal(first.loadedCount, 0)
  assert.equal(first.totalCount, 4)
  assert.equal(
    first.totalBytes,
    primary.bundled!.faces.reduce((s, f) => s + f.bytes, 0),
  )
  assert.equal(last.loadedCount, 4)
  assert.equal(last.loadedBytes, last.totalBytes)
})

test('loadedBytes stays monotonic while one face decodes WOFF2 and sibling streams emit chunks', async () => {
  const primary = chain[0]!
  const decodeGate = Promise.withResolvers<void>()
  const siblingGate = Promise.withResolvers<void>()
  const progressEvents: FontLoadProgress[] = []
  let fetchIndex = 0

  const loader = createFontLoader({
    fonts: new Set() as unknown as FontFaceSet,
    url,
    timeoutError,
    createObjectURL: () => 'blob:mock',
    revokeObjectURL: () => {},
    fetch: async () => {
      const index = fetchIndex++
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          if (index === 0) {
            controller.enqueue(new Uint8Array(primary.bundled!.faces[0]!.bytes))
            controller.close()
            return
          }
          controller.enqueue(new Uint8Array(1000))
          await siblingGate.promise
          controller.enqueue(new Uint8Array(2000))
          controller.close()
        },
      })
      return new Response(stream)
    },
    createFace: (family, _source, descriptors) => {
      const hold =
        descriptors.weight === '400' && descriptors.style === 'normal'
          ? () => decodeGate.promise
          : undefined
      return new Face(family, descriptors.style!, descriptors.weight!, hold) as unknown as FontFace
    },
  })

  const loading = loader.load(primary, (p) => progressEvents.push(p))
  // Let face 0 finish downloading and enter FontFace.load() while siblings still stream.
  await setImmediate()
  await setImmediate()
  siblingGate.resolve()
  await setImmediate()
  await setImmediate()
  decodeGate.resolve()
  await loading

  assert(progressEvents.length >= 4)
  for (let i = 1; i < progressEvents.length; i++) {
    assert(
      progressEvents[i]!.loadedBytes >= progressEvents[i - 1]!.loadedBytes,
      `loadedBytes regressed at event ${i}: ${progressEvents[i - 1]!.loadedBytes} -> ${progressEvents[i]!.loadedBytes}`,
    )
  }
  assert.equal(progressEvents.at(-1)!.loadedBytes, progressEvents.at(-1)!.totalBytes)
})

test('warm-cached faces bypass fetch/Blob and pass real URLs directly to FontFace; eviction falls back to streaming', async () => {
  const primary = chain[0]!
  const cached = new Set(primary.bundled!.faces.map((f) => url(f.file)))
  const fetched: string[] = []
  const sources: string[] = []
  const evicted: string[] = []
  let failOnce = true

  const loader = createFontLoader({
    fonts: new Set() as unknown as FontFaceSet,
    url,
    timeoutError,
    isCached: async (sourceUrl) => cached.has(sourceUrl),
    onEvict: (sourceUrl) => {
      evicted.push(sourceUrl)
      cached.delete(sourceUrl)
    },
    fetch: async (input) => {
      fetched.push(String(input))
      return new Response(new Uint8Array([1, 2, 3, 4]))
    },
    createObjectURL: () => 'blob:fallback',
    revokeObjectURL: () => {},
    createFace: (family, source, descriptors) => {
      sources.push(source)
      const shouldFail = failOnce && descriptors.weight === '700' && descriptors.style === 'normal'
      if (shouldFail) failOnce = false
      return new Face(
        family,
        descriptors.style!,
        descriptors.weight!,
        shouldFail
          ? async () => {
              throw new Error('stale cache entry')
            }
          : undefined,
      ) as unknown as FontFace
    },
  })

  assert.equal(await loader.isWarm(primary), true)
  await assert.rejects(loader.load(primary), /stale cache entry/)
  // All 4 initial loads used real URLs (zero fetch calls); only the failed face was evicted.
  assert.equal(fetched.length, 0)
  assert.equal(evicted.length, 1)
  assert(sources.every((source) => !source.includes('blob:')))

  // After eviction, isWarm is false and retrying streams only the evicted face.
  assert.equal(await loader.isWarm(primary), false)
  await loader.load(primary)
  assert.equal(fetched.length, 1)
  assert.equal(loader.available(primary), true)
  assert.equal(await loader.isWarm(primary), true)
})

test('stalled download aborts after inactivity timeout', async () => {
  const primary = oneFace(chain[0]!)
  const loader = createFontLoader({
    fonts: new Set() as unknown as FontFaceSet,
    url,
    timeoutError,
    stallTimeout: 30,
    createObjectURL: () => 'blob:mock',
    revokeObjectURL: () => {},
    fetch: async (_input, init) => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          init?.signal?.addEventListener('abort', () => {
            controller.error(new Error('aborted'))
          })
        },
      })
      return new Response(stream)
    },
    createFace: (family, _source, descriptors) =>
      new Face(family, descriptors.style!, descriptors.weight!) as unknown as FontFace,
  })
  await assert.rejects(loader.load(primary), /timeout/)
  assert.equal(loader.available(primary), false)
})

test('primary readiness does not wait for optional families; only a complete native family becomes available', async () => {
  const fallback = Promise.withResolvers<void>()
  const bold = Promise.withResolvers<void>()
  let applied = 0
  const loader = createFontLoader({
    fonts: new Set() as unknown as FontFaceSet,
    url,
    timeoutError,
    fetch: instantFetch,
    createObjectURL: () => 'blob:mock',
    revokeObjectURL: () => {},
    createFace: (family, _source, descriptors) => {
      const wait =
        family === chain[1]!.family
          ? () => fallback.promise
          : descriptors.weight === '700' && descriptors.style === 'normal'
            ? () => bold.promise
            : undefined
      return new Face(family, descriptors.style!, descriptors.weight!, wait) as unknown as FontFace
    },
  })
  let prepared = false
  const prepare = loader
    .prepare(chain, () => {
      applied++
    })
    .then(() => {
      prepared = true
    })
  await setImmediate()
  assert.equal(prepared, false)
  assert.equal(loader.available(chain[0]!), false)
  bold.resolve()
  await prepare
  assert.equal(loader.available(chain[0]!), true)
  assert.equal(loader.available(chain[1]!), false)
  assert.equal(loader.available(chain[2]!), true)
  assert.equal(applied, 0)
  fallback.resolve()
  await setImmediate()
  assert.equal(loader.available(chain[1]!), true)
  assert.equal(applied, 1)
})

test('an optional failure preserves the usable primary and can recover on the next application', async () => {
  let fail = true
  let ready = 0
  const loader = createFontLoader({
    fonts: new Set() as unknown as FontFaceSet,
    url,
    timeoutError,
    fetch: instantFetch,
    createObjectURL: () => 'blob:mock',
    revokeObjectURL: () => {},
    createFace: (family, _source, descriptors) =>
      new Face(family, descriptors.style!, descriptors.weight!, async () => {
        if (family === chain[1]!.family && fail) throw new Error('optional failed')
      }) as unknown as FontFace,
  })
  await loader.prepare(chain, () => {
    ready++
  })
  await setImmediate()
  assert.equal(loader.available(chain[0]!), true)
  assert.equal(loader.available(chain[1]!), false)
  assert.equal(ready, 0)
  fail = false
  await loader.prepare(chain, () => {
    ready++
  })
  await setImmediate()
  assert.equal(loader.available(chain[1]!), true)
  assert.equal(ready, 1)
})
