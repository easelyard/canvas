import { computed, toValue, type MaybeRefOrGetter } from 'vue'
import { dequal } from 'dequal'
import { useLocalStorage, type UseStorageOptions } from '@vueuse/core'

export interface ReadingPosition {
  x: number
  y: number
}
export interface FileMode {
  mode: 'source' | 'rendered'
  wrap: boolean
  formatted: boolean
  highlighted: boolean
}
export const initialFileMode: FileMode = {
  mode: 'rendered',
  wrap: false,
  formatted: false,
  highlighted: true,
}
export interface FileReading {
  source: ReadingPosition
  rendered: ReadingPosition
}
/** What cards of Assets keep in this browser: the file shown, how, and how far it was read. */
const [shownFile, shownMode, readTo] = ['canvas:asset-file', 'canvas:file-mode', 'canvas:file-view']
export const assetFileKey = (instance: string, node: string) => `${shownFile}:${instance}:${node}`
export const fileModeKey = (instance: string, node: string) => `${shownMode}:${instance}:${node}`
export const fileReadingKey = (instance: string, canvas: string, node: string) =>
  `${readTo}:${instance}:${canvas}:${node}`
/** A card's own keys. What it keeps for each file, or for its list, adds `:` and a name. */
export const filePreferenceKeys = (instance: string, canvas: string, node: string) => [
  assetFileKey(instance, node),
  fileModeKey(instance, node),
  fileReadingKey(instance, canvas, node),
]
/** The stored keys that are one of `own`, or add to one. */
function storedUnder(own: readonly string[], storage = localStorage) {
  const keys = Array.from({ length: storage.length }, (_, index) => storage.key(index)!)
  return keys.filter((key) => own.some((start) => key === start || key.startsWith(`${start}:`)))
}
/** Every key in use by an Asset card: its file, its list, and the view of each file it showed. */
export function assetCardKeys(instance: string, canvas: string, node: string, storage?: Storage) {
  try {
    return storedUnder(filePreferenceKeys(instance, canvas, node), storage)
  } catch {
    return [] // Storage may be unavailable.
  }
}
const position = (value: unknown): ReadingPosition => {
  const point = value as Partial<ReadingPosition> | undefined
  const coordinate = (value: unknown) =>
    typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1e8 ? value : 0
  return { x: coordinate(point?.x), y: coordinate(point?.y) }
}
export function fileMode(value: unknown, renderable: boolean): FileMode {
  const saved = value as Partial<FileMode> | undefined
  return {
    mode: renderable && saved?.mode !== 'source' ? 'rendered' : 'source',
    wrap: saved?.wrap === true,
    formatted: saved?.formatted === true,
    highlighted: saved?.highlighted !== false,
  }
}
export function fileReading(value: unknown): FileReading {
  const saved = value as Partial<FileReading> | undefined
  return { source: position(saved?.source), rendered: position(saved?.rendered) }
}

/** Preferences follow the file card; each canvas reference retains its own position.
 * Already open readers remain independent of another browser page's writes. */
export function useFileView(
  instance: MaybeRefOrGetter<string>,
  canvas: MaybeRefOrGetter<string>,
  node: MaybeRefOrGetter<string>,
  renderable: MaybeRefOrGetter<boolean>,
  canPersist = () => true,
  options: Pick<UseStorageOptions<unknown>, 'window'> = {},
) {
  const mode = useLocalStorage<FileMode | null>(
    () => fileModeKey(toValue(instance), toValue(node)),
    null,
    {
      ...options,
      listenToStorageChanges: false,
      writeDefaults: false,
      flush: 'sync',
      shallow: true,
      // The saved mode is kept as saved; whether this file renders applies only when it shows. A card
      // learns that just after it mounts, and reading it then must not turn Rendered into Source.
      serializer: {
        read(raw) {
          try {
            return fileMode(JSON.parse(raw), true)
          } catch {
            return null
          }
        },
        write(value) {
          return JSON.stringify(fileMode(value, true))
        },
      },
      onError() {
        /* A blocked or full browser store must not prevent reading. */
      },
    },
  )
  const positions = useLocalStorage<FileReading | null>(
    () => fileReadingKey(toValue(instance), toValue(canvas), toValue(node)),
    null,
    {
      ...options,
      listenToStorageChanges: false,
      writeDefaults: false,
      flush: 'sync',
      shallow: true,
      serializer: {
        read(raw) {
          try {
            return fileReading(JSON.parse(raw))
          } catch {
            return null
          }
        },
        write(value) {
          return JSON.stringify(fileReading(value))
        },
      },
      onError() {
        /* Reading works when storage is unavailable. */
      },
    },
  )
  const view = computed({
    get: () => fileMode(mode.value, toValue(renderable)),
    set(value: FileMode) {
      if (!canPersist()) return
      const next = fileMode(value, toValue(renderable))
      mode.value = dequal(next, fileMode(undefined, toValue(renderable))) ? null : next
    },
  })
  return {
    view,
    reading: computed(() => fileReading(positions.value)[view.value.mode]),
    remember(value: ReadingPosition) {
      if (!canPersist()) return
      const next = { ...fileReading(positions.value), [view.value.mode]: position(value) }
      positions.value =
        next.source.x || next.source.y || next.rendered.x || next.rendered.y ? next : null
    },
  }
}

/** Forget the views of cards that are gone, except the `retained` keys. */
export function pruneFileViews(
  instance: string,
  canvases: readonly { id: string; nodes: readonly { id: string; type: string }[] }[],
  storage?: Storage,
  retained: ReadonlySet<string> = new Set(),
) {
  const cards = canvases.flatMap((canvas) =>
    canvas.nodes
      .filter((node) => node.type === 'asset')
      .flatMap((node) => filePreferenceKeys(instance, canvas.id, node.id)),
  )
  try {
    const kept = new Set(storedUnder(cards, storage)).union(retained)
    const all = [shownFile, shownMode, readTo].map((kind) => `${kind}:${instance}`)
    for (const key of storedUnder(all, storage))
      if (!kept.has(key)) (storage ?? localStorage).removeItem(key)
  } catch {
    /* Storage may be unavailable. */
  }
}
