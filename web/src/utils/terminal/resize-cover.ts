/**
 * Whether the cover is over a terminal: the frame under it is not the one to look at. That is a
 * card while the user drags its size, or any view whose painted frame does not fit the grid it
 * expects — regardless of link state, so an unstable or dropped connection never reveals a
 * mismatched frame.
 */
export const showsCover = (view: {
  /** A frame has been on screen; before that the loading panel covers. */
  painted: boolean
  /** A captured app is shown in the terminal's place. */
  appShowing: boolean
  dragging: boolean
  /** The painted frame does not fit the grid this view expects. */
  mismatch: boolean
}) => view.painted && !view.appShowing && (view.dragging || view.mismatch)

/**
 * Whether `shown` can stand in for `target` without rewrapping or leaving empty space: the same
 * column count keeps line breaks intact, and at least as many rows fills the target from the
 * bottom with any extra top rows clipped.
 */
export const frameFits = (
  shown: { cols: number; rows: number },
  target: { cols: number; rows: number },
) => shown.cols === target.cols && shown.rows >= target.rows
