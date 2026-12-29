/**
 * The server's clock for ordering what browsers receive over different connections. It strictly
 * increases while the server runs, and a restarted server's is later.
 */
let last = 0
export const serverTime = () => {
  const now = performance.timeOrigin + performance.now()
  last = now > last ? now : last + 1
  return last
}
