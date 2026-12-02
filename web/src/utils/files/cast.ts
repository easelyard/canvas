// What Canvas reads of a terminal recording (asciicast) before the player does: whether it is one,
// and the terminal it starts in, so a preview can take the recording's own size.

/** A recording up to this size opens on a still as soon as it is shown; a larger one is read only
 * when it is played. */
export const castPreloadBytes = 8 * 1024 * 1024

/** The player's control bar, as tall as the player draws it. */
export const castControlBar = 32
/** The player's line height, its default, in em. */
export const castLineHeight = 1.3333333333

/**
 * A recording's first line: the format, version 2 or 3, and the terminal it starts in (v2's
 * `width`×`height`, v3's `term.cols`×`term.rows`) when it says. Anything else is no recording.
 */
export function castHeader(text: string): { cols?: number; rows?: number } | undefined {
  let header: Record<string, unknown>
  try {
    header = JSON.parse(text.split('\n', 1)[0]!)
  } catch {
    return
  }
  if (header?.version !== 2 && header?.version !== 3) return
  const term = header.term as Record<string, unknown> | undefined
  const cols = header.version === 3 ? term?.cols : header.width,
    rows = header.version === 3 ? term?.rows : header.height
  const size = (value: unknown) =>
    typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 10_000
  return size(cols) && size(rows) ? { cols: cols as number, rows: rows as number } : {}
}
