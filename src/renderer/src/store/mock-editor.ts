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
  initialSample?: string
  fields: RuleFields
}

// A real consent prompt can temporarily replace Settings. Keep edits only in
// the shell session so opening Settings again recovers the unfinished form.
export const useMockDraft = create<{
  form: EditingRule | null
  raw: { rules: MockRule[]; text: string } | null
}>(() => ({ form: null, raw: null }))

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
        ...(condition ? { initialSample: JSON.stringify(condition) } : {})
      }
    })
  }
  if (method !== undefined) openModal('settings', 'debug')
}
