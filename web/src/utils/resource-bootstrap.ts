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
  load: (onProgress: (progress: ResourceProgress) => void) => Promise<void>
}

export function createResourceBootstrapper(
  resources: readonly StartupResource[],
  fallbackError: () => string = () => 'Could not load resources',
) {
  const ready = ref(resources.length === 0)
  const loading = ref(false)
  const error = ref('')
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

  async function run(): Promise<void> {
    if (ready.value) return
    if (activeRun) return activeRun
    loading.value = true
    error.value = ''
    const task = (async () => {
      try {
        await Promise.all(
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
        ready.value = true
      } catch (reason) {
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
