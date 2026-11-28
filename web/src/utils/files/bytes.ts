/** A byte count in binary units, with the locale's number format. */
export function formatBytes(
  bytes: number,
  n: (value: number, options?: Intl.NumberFormatOptions) => string,
) {
  if (bytes < 1024) return `${n(bytes)} B`
  const unit = Math.min(4, Math.floor(Math.log(bytes) / Math.log(1024)))
  return `${n(bytes / 1024 ** unit, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} ${['B', 'KiB', 'MiB', 'GiB', 'TiB'][unit]}`
}
