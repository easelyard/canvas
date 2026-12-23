// How a Feature's timeline reads: what each stretch of time held, folded together, or every row as
// it was written. Each Feature keeps its own choice in this browser.
import { useLocalStorage } from '@vueuse/core'
import { t } from '../../plugins/i18n.ts'

export type TimelineMode = 'time' | 'raw'

export const useTimelineMode = (feature: 'automation' | 'devices') =>
  useLocalStorage<TimelineMode>(`canvas:${feature}:timeline-mode`, 'time', { writeDefaults: false })

export const timelineModes = (): { value: TimelineMode; label: string }[] => [
  { value: 'time', label: t('automation.timelineTime') },
  { value: 'raw', label: t('automation.timelineRaw') },
]
