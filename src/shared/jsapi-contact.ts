// The guest only needs the fixed field order. It never loads the catalog or
// waits on RPC, even for the first call in a new document.
import type { DevicePlatform } from './devices'

type FieldName = 'phoneNumber' | 'to' | 'cc' | 'bcc' | 'subject' | 'body'
export type ContactField = [FieldName, 'requiredText' | 'textList' | 'text']
export interface ContactSpec {
  mobileSince: string
  harmonySince: string
  fields: ContactField[]
}

const versions = { mobileSince: '3.44', harmonySince: '7.35' }
const phone: ContactSpec = { ...versions, fields: [['phoneNumber', 'requiredText']] }
const mail: ContactSpec = {
  ...versions,
  fields: [
    ['to', 'textList'],
    ['cc', 'textList'],
    ['bcc', 'textList'],
    ['subject', 'text'],
    ['body', 'text']
  ]
}
export function localContact(method: string) {
  if (method === 'makePhoneCall') return phone
  if (method === 'mailto') return mail
}

export function sameContactSpec(
  expected: ContactSpec | undefined,
  actual: ContactSpec | undefined
) {
  if (!expected) return actual === undefined
  return (
    !!actual &&
    actual.mobileSince === expected.mobileSince &&
    actual.harmonySince === expected.harmonySince &&
    Array.isArray(actual.fields) &&
    actual.fields.length === expected.fields.length &&
    expected.fields.every(([name, kind], i) => {
      const item = actual.fields[i]
      return Array.isArray(item) && item.length === 2 && item[0] === name && item[1] === kind
    })
  )
}

const shapes = ['missing', 'blank', 'text', 'strings', 'other'] as const
type Shape = (typeof shapes)[number]
export type ContactShape = Shape[]
export interface ContactTrace {
  platform: DevicePlatform
  shape: ContactShape
}

// Do not stringify, coerce, enumerate unknown keys or forward a page array.
// A field diagnostic must never prevent the original callback.
export function contactShape(
  method: string,
  args: Record<string, unknown>
): ContactShape | undefined {
  return localContact(method)?.fields.map(([name]): Shape => {
    try {
      if (!Object.hasOwn(args, name)) return 'missing'
      const value = args[name]
      if (value === undefined) return 'missing'
      if (typeof value === 'string') return value.trim() ? 'text' : 'blank'
      if (Array.isArray(value)) {
        for (const item of value) if (typeof item !== 'string') return 'other'
        return 'strings'
      }
    } catch {
      // Invalid page data. Retain no exception text.
    }
    return 'other'
  })
}

export function contactAtCall(
  method: string,
  shape: ContactShape | undefined,
  platform: DevicePlatform
): ContactTrace | undefined {
  if (!Array.isArray(shape) || shape.length !== localContact(method)?.fields.length) return
  const fields = Array.from(shape)
  if (!fields.every((s) => shapes.includes(s))) return
  return { platform, shape: fields }
}

// Apply the validated sidecar catalog locally. No field state goes into
// jsapi.analyze, the invocation log, or the matching and callback paths.
export function contactIssues(spec: ContactSpec, shape: ContactShape) {
  return spec.fields.flatMap<{ name: FieldName; reason: 'missing' | 'list' | 'blank' | 'text' }>(
    ([name, kind], i) => {
      const observed = shape[i]
      if (observed === 'missing')
        return kind === 'requiredText' ? [{ name, reason: 'missing' }] : []
      if (kind === 'textList') return observed === 'strings' ? [] : [{ name, reason: 'list' }]
      if (observed === 'blank') return kind === 'requiredText' ? [{ name, reason: 'blank' }] : []
      return observed === 'text' ? [] : [{ name, reason: 'text' }]
    }
  )
}
