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
 * Whether a frame may stand in for `target` in a maximized view, whose height follows the on-screen
 * keyboard: matching columns preserve line breaks, and frames align at the bottom, so extra rows
 * clip and a gap of up to two at the top is less disruptive than covering the whole terminal.
 */
export const tallEnough = (
  shown: { cols: number; rows: number },
  target: { cols: number; rows: number },
) => shown.cols === target.cols && shown.rows + 2 >= target.rows
