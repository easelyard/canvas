import { computed, reactive, ref } from 'vue'

export interface ResourceProgress {
  loadedCount: number
  totalCount: number
  loadedBytes: number
  totalBytes: number
}

export interface StartupResource {
  id: string
  totalCount: number
  totalBytes: number
  /** Returns true when this resource is confirmed warm-cached locally and will skip network download. */
  isWarm?: () => boolean | Promise<boolean>
  load: (onProgress: (progress: ResourceProgress) => void) => Promise<void>
}

export function createResourceBootstrapper(
  resources: readonly StartupResource[],
  fallbackError: () => string = () => 'Could not load resources',
) {
  const ready = ref(resources.length === 0)
  const loading = ref(false)
  const error = ref('')
  /** `null` while probing local caches, `true` when all startup resources are warm, `false` on cold load. */
  const warm = ref<boolean | null>(resources.length === 0 ? true : null)
  const progressMap = reactive<Record<string, ResourceProgress>>(
    Object.fromEntries(
      resources.map((resource) => [
        resource.id,
        {
          loadedCount: 0,
          totalCount: resource.totalCount,
          loadedBytes: 0,
          totalBytes: resource.totalBytes,
        },
      ]),
    ),
  )
  const completed = new Set<string>()
  let activeRun: Promise<void> | undefined

  const totalCount = computed(() =>
    resources.reduce((sum, resource) => sum + resource.totalCount, 0),
  )
  const totalBytes = computed(() =>
    resources.reduce((sum, resource) => sum + resource.totalBytes, 0),
  )
  const loadedCount = computed(() =>
    resources.reduce((sum, resource) => sum + (progressMap[resource.id]?.loadedCount ?? 0), 0),
  )
  const loadedBytes = computed(() =>
    resources.reduce((sum, resource) => sum + (progressMap[resource.id]?.loadedBytes ?? 0), 0),
  )
  const downloading = computed(() => !ready.value && warm.value === false)

  async function run(): Promise<void> {
    if (ready.value) return
    if (activeRun) return activeRun
    loading.value = true
    error.value = ''
    const task = (async () => {
      try {
        if (warm.value === null) {
          const checks = await Promise.all(
            resources.map(async (resource) => {
              if (completed.has(resource.id)) return true
              if (!resource.isWarm) return false
              try {
                return Boolean(await resource.isWarm())
              } catch {
                return false
              }
            }),
          )
          warm.value = checks.every(Boolean)
        }
        const results = await Promise.allSettled(
          resources.map(async (resource) => {
            if (completed.has(resource.id)) return
            await resource.load((progress) => {
              progressMap[resource.id] = progress
            })
            completed.add(resource.id)
            progressMap[resource.id] = {
              loadedCount: resource.totalCount,
              totalCount: resource.totalCount,
              loadedBytes: resource.totalBytes,
              totalBytes: resource.totalBytes,
            }
          }),
        )
        const rejected = results.find(
          (result): result is PromiseRejectedResult => result.status === 'rejected',
        )
        if (rejected) throw rejected.reason
        ready.value = true
      } catch (reason) {
        warm.value = false
        error.value = reason instanceof Error ? reason.message : fallbackError()
      } finally {
        loading.value = false
        activeRun = undefined
      }
    })()
    activeRun = task
    return task
  }

  return {
    ready,
    loading,
    warm,
    downloading,
    error,
    loadedCount,
    totalCount,
    loadedBytes,
    totalBytes,
    start: () => {
      void run()
    },
    retry: () => {
      void run()
    },
  }
}
