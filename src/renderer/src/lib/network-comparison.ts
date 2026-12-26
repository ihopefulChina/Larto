import type { ComparisonFilter, NetworkComparison } from '@shared/network'
export { comparisonFilters, type ComparisonFilter } from '@shared/network'

// Filtering intersects locally held paths with the checked, anonymous plan.
// Neither typing nor toggling a category causes another sidecar request.
export function comparisonView(data: NetworkComparison, text: string, filter: ComparisonFilter) {
  const query = text.trim().toLowerCase()
  const counts = { all: 0, errors: 0, slower: 0, added: 0, absent: 0 }
  const groups = data.groups.filter(({ method, origin, path, filters }) => {
    if (query && !(method + ' ' + origin + path).toLowerCase().includes(query)) return false
    counts.all++
    for (const key of filters) counts[key]++
    return filter === 'all' || filters.includes(filter)
  })
  groups.sort((a, b) => a.rank - b.rank)
  return { counts, groups }
}
