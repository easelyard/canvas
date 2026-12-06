const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
/** Natural name order, as the tree sorts each level: `file2` before `file10`, any case together. */
export const byName = (a: string, b: string) =>
  collator.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0)
