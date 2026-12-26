export const DEBUG_ACTIONS = ['debugger', 'network', 'jsapi', 'console'] as const
export const PAGE_ACTIONS = ['preview', 'cache', 'capture', 'mocks'] as const
export const TOOLBAR_ACTIONS = [...DEBUG_ACTIONS, ...PAGE_ACTIONS] as const
export type ToolbarAction = (typeof TOOLBAR_ACTIONS)[number]
export const DEFAULT_TOOLBAR: ToolbarAction[] = ['debugger', 'network', 'preview', 'cache']

export function isDebugAction(action: ToolbarAction) {
  return DEBUG_ACTIONS.some((key) => key === action)
}

export function normalizeToolbar(input: unknown): ToolbarAction[] {
  if (!Array.isArray(input)) return [...DEFAULT_TOOLBAR]
  const unique = new Set<ToolbarAction>()
  for (const item of input) if (TOOLBAR_ACTIONS.includes(item)) unique.add(item)
  if (input.length && !unique.size) return [...DEFAULT_TOOLBAR]
  const all = [...unique]
  return [...all.filter(isDebugAction), ...all.filter((key) => !isDebugAction(key))]
}

export type ToolbarPlan = { normal: ToolbarAction[][]; limited: ToolbarAction[][] }

// Give both groups the same space, lending spare slots to the longer group.
// A restricted connection must always have a visible way to turn it off.
export function localToolbarPlan(actions: ToolbarAction[]): ToolbarPlan {
  const right = actions.filter((id) => !isDebugAction(id))
  const rows = (limited: boolean) => {
    const left = actions.filter(isDebugAction)
    if (limited && !left.includes('network')) left.push('network')
    return [4, 5, 6, 7, 8].map((capacity) => {
      const n = Math.max(Math.ceil(capacity / 2), capacity - right.length)
      const row = left.slice(0, n)
      if (limited && !row.includes('network')) row[row.length - 1] = 'network'
      return row.concat(right.slice(0, capacity - row.length))
    })
  }
  return { normal: rows(false), limited: rows(true) }
}
