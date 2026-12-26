export type LocationDraft = { lat: string; lng: string; accuracy?: string }

// Keep transient text like "-" intact. A number input can expose an empty
// value while the user is typing, which would otherwise clear the setting.
export function parseLocation({ lat, lng, accuracy = '' }: LocationDraft) {
  const a = lat.trim(),
    b = lng.trim()
  if (!a && !b && !accuracy.trim()) return { value: null } as const
  if (!a || !b) return { error: 'incomplete', field: !a ? 'lat' : 'lng' } as const
  const valid = (s: string, max: number) =>
    /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(s) && Math.abs(Number(s)) <= max
  if (!valid(a, 90)) return { error: 'range', field: 'lat' } as const
  if (!valid(b, 180)) return { error: 'range', field: 'lng' } as const
  const meters = accuracy.trim()
  if (meters && (!valid(meters, Number.MAX_VALUE) || Number(meters) < 0))
    return { error: 'invalidAccuracy', field: 'accuracy' } as const
  return {
    value: {
      latitude: Number(a),
      longitude: Number(b),
      ...(meters && { accuracy: Number(meters) })
    }
  } as const
}
