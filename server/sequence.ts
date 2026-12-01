import { serverTime } from './server-time.ts'

// The server's sequence: one count that only goes up, by which what happened in Canvas is ordered.
// No clock can order it: the monotonic clock stops while a host sleeps and the wall clock goes on,
// and the wall clock steps. A listing takes the count before its read begins; a record made after
// that has a higher number, whatever the clocks did meanwhile.
let last = 0

/** A number above every one given before, for a record made now. */
export const nextSequence = () => ++last
/** The count now: whatever is numbered later happened after this point. */
export const currentSequence = () => last
/** The count goes on past the numbers records kept from before a restart. */
export function continueSequence(value: number) {
  if (value > last) last = value
}

/** When a read began: on the server's clock, which browsers order by, and in its sequence. */
export interface ReadMark {
  at: number
  sequence: number
}
export const readMark = (): ReadMark => ({ at: serverTime(), sequence: currentSequence() })
