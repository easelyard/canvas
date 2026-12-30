import type { ContentFontFace, ResolvedFont } from './font-catalog.ts'

export interface FontLoadProgress {
  loadedCount: number
  totalCount: number
  loadedBytes: number
  totalBytes: number
}

interface FontLoaderOptions {
  fonts: FontFaceSet
  url: (file: string) => string
  createFace?: (family: string, source: string, descriptors: FontFaceDescriptors) => FontFace
  fetch?: typeof fetch
  createObjectURL?: (blob: Blob) => string
  revokeObjectURL?: (url: string) => void
  /** Returns true when `url` is confirmed cached locally and can load directly via `FontFace(url)`. */
  isCached?: (url: string) => boolean | Promise<boolean>
  /** Called once a cold streaming fetch finishes, e.g. to seed Cache Storage before a SW takes control. */
  onDownload?: (url: string, blob: Blob) => void
  /** Called when a direct cached-URL load fails so a subsequent retry falls back to streaming. */
  onEvict?: (url: string) => void
  /** Inactivity timeout in milliseconds without chunk progress on cold streaming downloads. Defaults to 20s. */
  stallTimeout?: number
  timeoutError: () => Error
}

interface InFlightFile {
  promise: Promise<Blob>
  loaded: number
  listeners: Set<() => void>
}

async function streamFontBlob(
  fetchFn: typeof fetch,
  url: string,
  expectedBytes: number,
  stallTimeout: number,
  timeoutError: () => Error,
  onBytes: (loaded: number) => void,
): Promise<Blob> {
  const controller = new AbortController()
  let timedOut = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const arm = () => {
    clearTimeout(timer)
    timer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, stallTimeout)
  }
  arm()
  try {
    const response = await fetchFn(url, { signal: controller.signal })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    arm()
    if (response.body && typeof response.body.getReader === 'function') {
      const reader = response.body.getReader()
      const chunks: BlobPart[] = []
      let loaded = 0
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        arm()
        if (value) {
          chunks.push(value as BlobPart)
          loaded += value.byteLength
          onBytes(loaded)
        }
      }
      onBytes(Math.max(loaded, expectedBytes))
      return new Blob(chunks, { type: 'font/woff2' })
    }
    const blob = await response.blob()
    onBytes(Math.max(blob.size, expectedBytes))
    return blob
  } catch (error) {
    if (timedOut) throw timeoutError()
    throw error
  } finally {
    clearTimeout(timer)
  }
}

function resolveDefaults(options: FontLoaderOptions) {
  return {
    stallTimeout: options.stallTimeout ?? 20_000,
    fetchFn: options.fetch ?? (typeof fetch === 'function' ? fetch : undefined),
    createObjectURL:
      options.createObjectURL ??
      (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
        ? (blob: Blob) => URL.createObjectURL(blob)
        : undefined),
    revokeObjectURL:
      options.revokeObjectURL ??
      (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function'
        ? (url: string) => URL.revokeObjectURL(url)
        : undefined),
    createFace:
      options.createFace ||
      ((family: string, source: string, descriptors: FontFaceDescriptors) =>
        new FontFace(family, source, descriptors)),
  }
}

async function queryCached(
  isCached: FontLoaderOptions['isCached'],
  sourceUrl: string,
): Promise<boolean> {
  if (!isCached) return false
  try {
    return Boolean(await isCached(sourceUrl))
  } catch {
    return false
  }
}

function summarizeProgress(
  font: ResolvedFont,
  completedFaces: ReadonlySet<string>,
  downloadedFiles: ReadonlySet<string>,
  inFlightFiles: ReadonlyMap<string, InFlightFile>,
  totalBytes: number,
): FontLoadProgress {
  let loadedCount = 0
  let loadedBytes = 0
  for (const source of font.bundled!.faces) {
    if (completedFaces.has(`${font.family}/${source.file}`)) {
      loadedCount++
      loadedBytes += source.bytes
    } else if (downloadedFiles.has(source.file)) {
      loadedBytes += source.bytes
    } else {
      const active = inFlightFiles.get(source.file)
      if (active) loadedBytes += Math.min(active.loaded, source.bytes)
    }
  }
  return {
    loadedCount,
    totalCount: font.bundled!.faces.length,
    loadedBytes: Math.min(loadedBytes, totalBytes),
    totalBytes,
  }
}

function faceDescriptors(font: ResolvedFont, source: ContentFontFace): FontFaceDescriptors {
  return {
    style: source.style,
    weight: source.weight,
    ...(font.sizeAdjust ? { sizeAdjust: font.sizeAdjust } : {}),
  }
}

function woff2Source(url: string): string {
  return `url(${JSON.stringify(url)}) format("woff2")`
}

/** Reuse each successful or pending face, including across interrupted settings previews. */
export function createFontLoader(options: FontLoaderOptions) {
  const { stallTimeout, fetchFn, createObjectURL, revokeObjectURL, createFace } =
    resolveDefaults(options)
  const faceRequests = new Map<string, Promise<FontFace>>()
  const completedFaces = new Set<string>()
  const downloadedFiles = new Set<string>()
  const inFlightFiles = new Map<string, InFlightFile>()
  const ready = new Set<string>()
  const faces = new Set<FontFace>()

  function downloadFile(source: ContentFontFace, onChunk?: () => void): Promise<Blob> {
    const existing = inFlightFiles.get(source.file)
    if (existing) {
      if (onChunk) existing.listeners.add(onChunk)
      return existing.promise
    }
    const sourceUrl = options.url(source.file)
    const entry: InFlightFile = {
      promise: undefined!,
      loaded: 0,
      listeners: new Set(onChunk ? [onChunk] : []),
    }
    entry.promise = streamFontBlob(
      fetchFn!,
      sourceUrl,
      source.bytes,
      stallTimeout,
      options.timeoutError,
      (loaded) => {
        entry.loaded = loaded
        for (const listener of entry.listeners) listener()
      },
    )
      .then((blob) => {
        // Retain full downloaded byte credit while FontFace.load() decodes WOFF2 asynchronously.
        downloadedFiles.add(source.file)
        options.onDownload?.(sourceUrl, blob)
        return blob
      })
      .finally(() => {
        if (inFlightFiles.get(source.file) === entry) inFlightFiles.delete(source.file)
      })
    inFlightFiles.set(source.file, entry)
    return entry.promise
  }

  function loadFace(
    font: ResolvedFont,
    source: ContentFontFace,
    onProgress?: () => void,
  ): Promise<FontFace> {
    const key = `${font.family}/${source.file}`
    const existing = faceRequests.get(key)
    if (existing) {
      if (onProgress) inFlightFiles.get(source.file)?.listeners.add(onProgress)
      return existing
    }
    const sourceUrl = options.url(source.file)
    const descriptors = faceDescriptors(font, source)
    const request = (async () => {
      const canStream = Boolean(
        fetchFn && createObjectURL && revokeObjectURL && typeof Blob !== 'undefined',
      )
      if (!canStream || (await queryCached(options.isCached, sourceUrl))) {
        try {
          return await createFace(font.family, woff2Source(sourceUrl), descriptors).load()
        } catch (error) {
          options.onEvict?.(sourceUrl)
          throw error
        }
      }
      const blob = await downloadFile(source, onProgress)
      const objectUrl = createObjectURL!(blob)
      try {
        return await createFace(font.family, woff2Source(objectUrl), descriptors).load()
      } finally {
        revokeObjectURL!(objectUrl)
      }
    })()
      .then((loaded) => {
        completedFaces.add(key)
        onProgress?.()
        return loaded
      })
      .catch((error) => {
        downloadedFiles.delete(source.file)
        if (faceRequests.get(key) === request) faceRequests.delete(key)
        throw error
      })
    faceRequests.set(key, request)
    return request
  }

  async function isWarm(font: ResolvedFont): Promise<boolean> {
    if (!font.bundled || ready.has(font.family)) return true
    if (!options.isCached) return false
    const checks = await Promise.all(
      font.bundled.faces.map((face) => queryCached(options.isCached, options.url(face.file))),
    )
    return checks.every(Boolean)
  }

  async function load(
    font: ResolvedFont,
    onProgress?: (progress: FontLoadProgress) => void,
  ): Promise<void> {
    if (!font.bundled) return
    const totalCount = font.bundled.faces.length
    const totalBytes = font.bundled.faces.reduce((sum, face) => sum + face.bytes, 0)
    if (ready.has(font.family)) {
      onProgress?.({ loadedCount: totalCount, totalCount, loadedBytes: totalBytes, totalBytes })
      return
    }
    const report = onProgress
      ? () =>
          onProgress(
            summarizeProgress(font, completedFaces, downloadedFiles, inFlightFiles, totalBytes),
          )
      : undefined
    report?.()
    const loaded = await Promise.all(font.bundled.faces.map((face) => loadFace(font, face, report)))
    // Add all styles of a family atomically so partial weights/styles never appear.
    for (const face of loaded) {
      options.fonts.add(face)
      faces.add(face)
    }
    ready.add(font.family)
    report?.()
  }

  async function prepare(chain: ResolvedFont[], fallbackReady?: () => void): Promise<void> {
    const [primary, ...fallbacks] = chain
    if (primary?.bundled) await load(primary)
    for (const font of fallbacks) {
      if (!font.bundled || ready.has(font.family)) continue
      void load(font).then(fallbackReady, () => {
        /* Retry optional families on the next application. */
      })
    }
  }

  return {
    isWarm,
    load,
    prepare,
    share(target: FontFaceSet) {
      for (const face of faces) target.add(face)
    },
    available: (font: ResolvedFont) => !font.bundled || ready.has(font.family),
  }
}
