export function storageSize(bytes: number | undefined) {
  if (bytes === undefined) return '—'
  if (bytes < 1024) return bytes + ' B'
  const n = Math.min(3, Math.floor(Math.log(bytes) / Math.log(1024)))
  return (bytes / 1024 ** n).toFixed(1) + ' ' + ['B', 'KiB', 'MiB', 'GiB'][n]
}
