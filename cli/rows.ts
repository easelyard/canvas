/** One line about one thing: what it is, its ID if it has one, and what to know of it. */
export type Row = [type: string, id: string | undefined, description: string]

/** Prints rows in aligned columns, `-` standing for no ID. */
export function printRows(rows: Row[]) {
  const width = (column: 0 | 1) => Math.max(...rows.map((row) => (row[column] ?? '-').length))
  const [types, ids] = [width(0), width(1)]
  for (const [type, id, description] of rows)
    process.stdout.write(`${type.padEnd(types)}  ${(id ?? '-').padEnd(ids)}  ${description}\n`)
}
