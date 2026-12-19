// One way to say a time across the app: the day with its clock, or the clock alone on a line that
// already names its day. Times arrive from the server in milliseconds.
import { useI18n } from 'vue-i18n'

export function useTimeFormat() {
  const { d } = useI18n()
  const when = (time: number) => d(time, { dateStyle: 'medium', timeStyle: 'short' })
  const clock = (time: number) => d(time, { timeStyle: 'short' })
  const date = (time: number) => d(time, { dateStyle: 'medium' })
  const compact = (time: number) =>
    date(time) === date(Date.now())
      ? clock(time)
      : d(time, { month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' })
  return { when, clock, date, compact }
}
