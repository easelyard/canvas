export interface WordmarkLetterSpec {
  id: string
  /** Exact DM Sans (wght 600, opsz 32) filled glyph outline in 30px / -0.05em tracking space. */
  glyph: string
  /** Calligraphic centerline mask strokes that smoothly reveal `glyph`. */
  strokes: readonly {
    id: string
    d: string
    width: number
    /** Fraction along the preceding stroke where this branch sprouts (undefined = starts letter). */
    branchOfPrev?: number
  }[]
}

/** Unified pure-fill sharp-cornered Canvas mark (24x24 grid, 18x16 outer, uniform wall 2). */
export const CANVAS_GLYPH_PATH = 'M3 4H21V20H3ZM5 6V9H19V6ZM5 11V18H9V11ZM11 11V18H19V11Z'

/**
 * Three constant-velocity centerline strokes for revealing the Canvas mark:
 * frame (61u) crosses (4, 10) at 56u -> bar (16u) crosses (10, 10) at 62u -> divider (10u).
 * Both internal bars land together at 72u so every segment travels at identical pixel speed.
 */
export const CANVAS_ICON_SPAN = 72
export const CANVAS_ICON_STROKES = [
  { id: 'frame', d: 'M3 5 H20 V19 H4 V5', startU: 0, len: 61 },
  { id: 'bar', d: 'M4 10 H20', startU: 56, len: 16 },
  { id: 'div', d: 'M10 10 V20', startU: 62, len: 10 },
] as const

export const CANVAS_WORDMARK_VIEWBOX = '1 8.5 89 16.2'

/**
 * Deterministic DM Sans 600 "canvas" wordmark paths + junction-branched centerline masks.
 * Each letter is masked independently so adjacent glyphs never bleed under tight -0.05em tracking.
 */
export const CANVAS_WORDMARK_LETTERS: readonly WordmarkLetterSpec[] = [
  {
    id: 'c',
    glyph:
      'M8.83 24.36Q6.52 24.36 4.78 23.37Q3.05 22.37 2.08 20.61Q1.11 18.86 1.11 16.57Q1.11 14.26 2.10 12.51Q3.09 10.76 4.84 9.76Q6.58 8.76 8.83 8.76Q11.65 8.76 13.57 10.23Q15.49 11.69 16.01 14.24L12.23 14.24Q11.95 13.06 11.01 12.42Q10.08 11.78 8.80 11.78Q7.70 11.78 6.79 12.33Q5.87 12.88 5.33 13.95Q4.78 15.02 4.78 16.56Q4.78 17.69 5.09 18.57Q5.40 19.45 5.94 20.06Q6.49 20.67 7.22 20.99Q7.95 21.31 8.80 21.31Q9.66 21.31 10.35 21.02Q11.05 20.74 11.55 20.19Q12.04 19.65 12.23 18.88L16.01 18.88Q15.49 21.37 13.57 22.86Q11.64 24.36 8.83 24.36Z',
    strokes: [
      {
        id: 'c',
        d: 'M15.4 15.0 C14.0 9.4, 2.8 9.4, 2.8 16.5 C2.8 23.6, 14.0 23.8, 15.4 18.2',
        width: 5.8,
      },
    ],
  },
  {
    id: 'a1',
    glyph:
      'M22.21 24.36Q20.38 24.36 19.18 23.75Q17.98 23.14 17.41 22.11Q16.83 21.07 16.83 19.84Q16.83 18.43 17.56 17.38Q18.30 16.34 19.74 15.76Q21.18 15.18 23.31 15.18L27.13 15.18Q27.13 13.98 26.78 13.21Q26.43 12.43 25.73 12.04Q25.03 11.66 23.98 11.66Q22.73 11.66 21.82 12.24Q20.92 12.83 20.72 14.02L17.18 14.02Q17.35 12.38 18.26 11.21Q19.18 10.04 20.67 9.40Q22.16 8.76 23.99 8.76Q26.12 8.76 27.63 9.49Q29.14 10.22 29.94 11.57Q30.73 12.93 30.73 14.85L30.73 24.00L27.71 24.00L27.34 21.60L27.28 21.60Q26.90 22.25 26.39 22.76Q25.88 23.27 25.25 23.62Q24.62 23.97 23.86 24.17Q23.10 24.36 22.21 24.36ZM23.15 21.52Q24.05 21.52 24.74 21.20Q25.43 20.88 25.92 20.31Q26.41 19.75 26.68 19.02Q26.96 18.30 27.02 17.51L27.02 17.50L23.69 17.50Q22.61 17.50 21.93 17.77Q21.24 18.03 20.93 18.49Q20.62 18.96 20.62 19.56Q20.62 20.18 20.93 20.62Q21.24 21.07 21.81 21.29Q22.38 21.52 23.15 21.52Z',
    strokes: [
      {
        id: 'a1-stem',
        d: 'M17.8 14.6 C19.8 9.5, 29.0 9.5, 29.0 15.0 L29.2 25.0',
        width: 5.8,
      },
      {
        id: 'a1-bowl',
        d: 'M29.6 16.4 C22.2 15.5, 18.6 16.8, 18.6 19.8 C18.6 23.1, 24.2 23.8, 29.6 20.0',
        width: 6.0,
        branchOfPrev: 0.56,
      },
    ],
  },
  {
    id: 'n',
    glyph:
      'M32.19 24.00L32.19 9.12L35.33 9.12L35.62 11.59L35.68 11.59Q36.40 10.29 37.68 9.52Q38.95 8.76 40.75 8.76Q42.57 8.76 43.86 9.53Q45.15 10.29 45.84 11.81Q46.53 13.32 46.53 15.55L46.53 24.00L42.95 24.00L42.95 15.89Q42.95 13.91 42.12 12.85Q41.30 11.80 39.60 11.80Q38.50 11.80 37.64 12.34Q36.78 12.88 36.28 13.87Q35.79 14.87 35.79 16.31L35.79 24.00Z',
    strokes: [
      { id: 'n-stem', d: 'M34.0 8.2 L34.0 25.0', width: 5.6 },
      {
        id: 'n-arch',
        d: 'M34.0 13.6 C36.4 9.6, 44.8 9.4, 44.8 14.8 L44.8 25.0',
        width: 5.6,
        branchOfPrev: 0.31,
      },
    ],
  },
  {
    id: 'v',
    glyph:
      'M51.99 24.00L46.76 9.12L50.54 9.12L54.36 21.05L54.43 21.05L58.27 9.12L62.00 9.12L56.77 24.00Z',
    strokes: [{ id: 'v', d: 'M48.2 8.0 L54.4 24.2 L60.6 8.0', width: 6.0 }],
  },
  {
    id: 'a2',
    glyph:
      'M67.42 24.36Q65.59 24.36 64.39 23.75Q63.19 23.14 62.62 22.11Q62.04 21.07 62.04 19.84Q62.04 18.43 62.77 17.38Q63.51 16.34 64.95 15.76Q66.39 15.18 68.52 15.18L72.34 15.18Q72.34 13.98 71.99 13.21Q71.64 12.43 70.94 12.04Q70.24 11.66 69.19 11.66Q67.94 11.66 67.03 12.24Q66.13 12.83 65.93 14.02L62.39 14.02Q62.56 12.38 63.47 11.21Q64.39 10.04 65.88 9.40Q67.37 8.76 69.20 8.76Q71.33 8.76 72.84 9.49Q74.35 10.22 75.15 11.57Q75.94 12.93 75.94 14.85L75.94 24.00L72.92 24.00L72.55 21.60L72.49 21.60Q72.11 22.25 71.60 22.76Q71.09 23.27 70.46 23.62Q69.83 23.97 69.07 24.17Q68.31 24.36 67.42 24.36ZM68.36 21.52Q69.26 21.52 69.95 21.20Q70.64 20.88 71.13 20.31Q71.62 19.75 71.89 19.02Q72.17 18.30 72.23 17.51L72.23 17.50L68.90 17.50Q67.82 17.50 67.14 17.77Q66.45 18.03 66.14 18.49Q65.83 18.96 65.83 19.56Q65.83 20.18 66.14 20.62Q66.45 21.07 67.02 21.29Q67.59 21.52 68.36 21.52Z',
    strokes: [
      {
        id: 'a2-stem',
        d: 'M63.0 14.6 C65.0 9.5, 74.2 9.5, 74.2 15.0 L74.4 25.0',
        width: 5.8,
      },
      {
        id: 'a2-bowl',
        d: 'M74.8 16.4 C67.4 15.5, 63.8 16.8, 63.8 19.8 C63.8 23.1, 69.4 23.8, 74.8 20.0',
        width: 6.0,
        branchOfPrev: 0.56,
      },
    ],
  },
  {
    id: 's',
    glyph:
      'M83.48 24.36Q81.56 24.36 80.07 23.71Q78.58 23.07 77.69 21.92Q76.79 20.78 76.62 19.29L80.23 19.29Q80.39 19.90 80.78 20.43Q81.18 20.96 81.85 21.28Q82.52 21.60 83.45 21.60Q84.34 21.60 84.90 21.35Q85.46 21.09 85.74 20.68Q86.01 20.27 86.01 19.81Q86.01 19.14 85.62 18.78Q85.23 18.41 84.48 18.17Q83.74 17.92 82.72 17.66Q81.77 17.42 80.78 17.11Q79.80 16.81 78.98 16.35Q78.17 15.89 77.67 15.16Q77.17 14.43 77.17 13.35Q77.17 12.06 77.88 11.02Q78.58 9.97 79.90 9.37Q81.22 8.76 83.06 8.76Q85.65 8.76 87.23 9.97Q88.81 11.19 89.07 13.37L85.65 13.37Q85.51 12.49 84.83 12.01Q84.15 11.53 83.04 11.53Q81.90 11.53 81.29 11.98Q80.68 12.43 80.68 13.10Q80.68 13.57 81.07 13.90Q81.45 14.24 82.18 14.48Q82.91 14.72 83.92 14.99Q85.47 15.37 86.75 15.84Q88.04 16.30 88.82 17.14Q89.61 17.97 89.61 19.51Q89.64 20.91 88.89 22.01Q88.13 23.11 86.76 23.73Q85.39 24.36 83.48 24.36Z',
    strokes: [
      {
        id: 's',
        d: 'M88.6 14.0 C87.4 9.2, 78.6 9.6, 78.6 13.0 C78.6 16.4, 88.0 16.0, 88.0 19.8 C88.0 23.6, 79.2 23.8, 77.2 18.6',
        width: 6.0,
      },
    ],
  },
]

export interface ScheduledStroke {
  id: string
  length: number
  start: number
  end: number
}

const INTER_LETTER_OVERLAP = 0.36
const CUBIC_SAMPLES = 64

type Point = readonly [number, number]

function cubicLength(p0: Point, p1: Point, p2: Point, p3: Point): number {
  let length = 0
  let [prevX, prevY] = p0
  for (let i = 1; i <= CUBIC_SAMPLES; i++) {
    const t = i / CUBIC_SAMPLES
    const u = 1 - t
    const x = u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0]
    const y = u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1]
    length += Math.hypot(x - prevX, y - prevY)
    prevX = x
    prevY = y
  }
  return length
}

/** Computes arc length for absolute M/L/C SVG stroke paths without DOM measurement. */
export function measureSvgPathLength(d: string): number {
  const tokens = d.match(/[MLC]|-?\d+(?:\.\d+)?/g)
  if (!tokens) return 0
  let i = 0
  let cx = 0
  let cy = 0
  let total = 0
  while (i < tokens.length) {
    const cmd = tokens[i++]
    if (cmd === 'M') {
      cx = Number(tokens[i++])
      cy = Number(tokens[i++])
    } else if (cmd === 'L') {
      const x = Number(tokens[i++])
      const y = Number(tokens[i++])
      total += Math.hypot(x - cx, y - cy)
      cx = x
      cy = y
    } else if (cmd === 'C') {
      const p1: Point = [Number(tokens[i++]), Number(tokens[i++])]
      const p2: Point = [Number(tokens[i++]), Number(tokens[i++])]
      const p3: Point = [Number(tokens[i++]), Number(tokens[i++])]
      total += cubicLength([cx, cy], p1, p2, p3)
      ;[cx, cy] = p3
    }
  }
  return total
}

/**
 * Schedules every letter's centerline strokes at ONE uniform physical pen speed based on
 * arc lengths, with junction branching inside multi-stroke letters and smooth overlap.
 */
export function scheduleWordmarkStrokes(
  lengths: Readonly<Record<string, number>>,
): Record<string, ScheduledStroke> {
  const placed: { id: string; length: number; startU: number; endU: number }[] = []
  let cursor = 0
  for (let i = 0; i < CANVAS_WORDMARK_LETTERS.length; i++) {
    const letter = CANVAS_WORDMARK_LETTERS[i]!
    const entries: { id: string; length: number; offsetU: number }[] = []
    let spanU = 0
    for (const stroke of letter.strokes) {
      const length = lengths[stroke.id] || 1
      const prev = entries.at(-1)
      const offsetU =
        prev && stroke.branchOfPrev !== undefined
          ? prev.offsetU + prev.length * stroke.branchOfPrev
          : 0
      entries.push({ id: stroke.id, length, offsetU })
      spanU = Math.max(spanU, offsetU + length)
    }
    const baseU = i === 0 ? 0 : cursor - spanU * INTER_LETTER_OVERLAP
    for (const entry of entries) {
      placed.push({
        id: entry.id,
        length: entry.length,
        startU: baseU + entry.offsetU,
        endU: baseU + entry.offsetU + entry.length,
      })
    }
    cursor = baseU + spanU
  }
  const total = cursor || 1
  return Object.fromEntries(
    placed.map((item) => [
      item.id,
      { id: item.id, length: item.length, start: item.startU / total, end: item.endU / total },
    ]),
  )
}

/** Precomputed static stroke schedule for the deterministic Canvas wordmark. */
export const CANVAS_WORDMARK_SCHEDULE: Readonly<Record<string, ScheduledStroke>> =
  scheduleWordmarkStrokes(
    Object.fromEntries(
      CANVAS_WORDMARK_LETTERS.flatMap((letter) =>
        letter.strokes.map((stroke) => [stroke.id, measureSvgPathLength(stroke.d)]),
      ),
    ),
  )

export function spanProgress(ratio: number, start: number, end: number): number {
  if (end <= start) return ratio >= end ? 1 : 0
  return Math.max(0, Math.min(1, (ratio - start) / (end - start)))
}
