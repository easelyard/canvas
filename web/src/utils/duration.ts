/** Milliseconds as a running time: minutes and seconds, and hours before them once there are any. */
export function clock(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  const parts = [Math.floor(seconds / 3600), Math.floor((seconds % 3600) / 60), seconds % 60]
  return parts
    .slice(parts[0] ? 0 : 1)
    .map((part, index) => (index ? String(part).padStart(2, '0') : String(part)))
    .join(':')
}
