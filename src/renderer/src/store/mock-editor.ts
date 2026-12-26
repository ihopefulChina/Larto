import { sdkFilters, type SdkCondition } from '@shared/jsapi-catalog'
import { create } from 'zustand'
import { ruleFields, type RuleFields } from '@/jsapi/mock-editor'
import type { MockRule } from '@shared/mock-rules'
import { useApp } from './app'

export interface EditingRule {
  rules: MockRule[]
  index: number | null
  fromTrace: boolean
  original: RuleFields
  copied?: boolean
  saving?: boolean
  failed?: boolean
  sample?: string
  generated?: SdkCondition | undefined
  fields: RuleFields
}

export interface BatchDraft {
  rules: MockRule[]
  text: string
  append?: boolean
  saving?: boolean
  failed?: boolean
  // One-click ordering and enable actions must work even with an invalid legacy regex.
  ordered?: MockRule[]
}

// A real consent prompt can temporarily replace Settings. Keep edits only in
// the shell session so opening Settings again recovers the unfinished form.
export const useMockDraft = create<{
  form: EditingRule | null
  raw: BatchDraft | null
}>(() => ({ form: null, raw: null }))

export function staleBatch(draft: BatchDraft, current: MockRule[]) {
  return draft.rules !== current && JSON.stringify(draft.rules) !== JSON.stringify(current)
}

export async function applyBatch(draft: BatchDraft, next: MockRule[]) {
  if (
    draft.saving ||
    useMockDraft.getState().raw !== draft ||
    staleBatch(draft, useApp.getState().settings.mockRules)
  )
    return
  const pending = { ...draft, saving: true, failed: false }
  useMockDraft.setState({ raw: pending })
  try {
    await useApp.getState().setSetting('mockRules', next)
    if (useMockDraft.getState().raw === pending) useMockDraft.setState({ raw: null })
  } catch {
    if (useMockDraft.getState().raw === pending)
      useMockDraft.setState({ raw: { ...draft, failed: true } })
  }
}

export function applyOrder(rules: MockRule[], ordered: MockRule[]) {
  if (useMockDraft.getState().raw || useMockDraft.getState().form) return
  const draft = { rules, ordered, text: JSON.stringify(ordered, null, 2) }
  if (staleBatch(draft, useApp.getState().settings.mockRules)) return
  useMockDraft.setState({ raw: draft })
  void applyBatch(draft, ordered)
}

export function beginRule(index: number | null, method?: string, condition?: SdkCondition) {
  const { settings, openModal, modal, consent } = useApp.getState()
  if (method !== undefined && (modal || consent)) return
  const { form, raw } = useMockDraft.getState()
  const rules = settings.mockRules
  if (!form && !raw && (index === null || rules[index])) {
    const fields = ruleFields(index === null ? undefined : rules[index], method)
    if (index === null && condition) fields.paramRules = sdkFilters(condition)
    useMockDraft.setState({
      form: {
        rules,
        index,
        original: fields,
        fields,
        fromTrace: method !== undefined,
        ...(condition
          ? {
              sample: JSON.stringify(condition),
              ...(index === null ? { generated: condition } : {})
            }
          : {})
      }
    })
  }
  if (method !== undefined) openModal('settings', 'debug')
}

export function duplicateRule(index: number, suffix: string) {
  const { form, raw } = useMockDraft.getState()
  const rules = useApp.getState().settings.mockRules
  const rule = rules[index]
  if (form || raw || !rule) return
  const fields = ruleFields(rule)
  fields.ruleName += suffix
  useMockDraft.setState({
    form: { rules, index: null, original: fields, fields, fromTrace: false, copied: true }
  })
}
