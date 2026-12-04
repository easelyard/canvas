// How a session's timeline reads: the actions of each stretch of work folded together, or every
// row as it was written. One choice serves the session's page and each terminal's.
import { useLocalStorage } from '@vueuse/core'

export type TimelineMode = 'time' | 'raw'

export const useTimelineMode = () =>
  useLocalStorage<TimelineMode>('canvas:automation:timeline-mode', 'time', {
    listenToStorageChanges: true,
    writeDefaults: false,
  })
