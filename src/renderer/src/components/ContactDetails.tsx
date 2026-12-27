import { contactIssues, type ContactSpec, type ContactTrace } from '@shared/jsapi-contact'
import { openMethods } from '@/jsapi/catalog'
import { useT } from '@/store/app'
import '../styles/contact-details.css'

interface Props {
  method: string
  spec: ContactSpec
}

export function ContactReference({
  method,
  spec,
  pc,
  copy
}: Props & {
  pc: boolean
  copy: (value: string) => void
}) {
  const t = useT()
  const required = spec.fields.some(([, kind]) => kind === 'requiredText')
  const template = () =>
    Object.fromEntries(spec.fields.map(([name, kind]) => [name, kind === 'textList' ? [] : '']))
  return (
    <section className="contactReference" data-pc={pc}>
      <p>{t(method === 'mailto' ? 'contact.mail' : 'contact.phone')}</p>
      <p className="contactPlatforms">
        {t('contact.support')
          .replace('{mobile}', spec.mobileSince)
          .replace('{harmony}', spec.harmonySince)}
      </p>
      <div className="methodLabel">
        {t(required ? 'contact.required' : 'contact.optional')}
        <button
          type="button"
          className="contactCopy"
          onClick={() => copy(JSON.stringify(template(), null, 2))}
        >
          {t('contact.template')}
        </button>
      </div>
      <dl>
        {spec.fields.map(([name, kind]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{kind === 'textList' ? 'string[]' : 'string'}</dd>
          </div>
        ))}
      </dl>
    </section>
  )
}

export function ContactCheck({
  method,
  spec,
  trace,
  readOnly
}: Props & { readOnly?: boolean; trace: ContactTrace }) {
  const t = useT()
  const issues = contactIssues(spec, trace.shape)
  const present = spec.fields.filter((_, i) => trace.shape[i] !== 'missing').map(([name]) => name)
  return (
    <section className="contactCheck" data-platform={trace.platform} data-issues={!!issues.length}>
      {trace.platform === 'pc' && <p className="contactWarning">{t('contact.pc')}</p>}
      {issues.length ? (
        issues.map(({ name, reason }) => (
          <p key={name} className="contactWarning" data-field={name} data-issue={reason}>
            <code>{name}</code> · {t(`contact.${reason}`)}
          </p>
        ))
      ) : (
        <p>
          {present.length
            ? [t('contact.valid'), present.join(', ')].join(' · ')
            : t('contact.empty')}
        </p>
      )}
      <p>{t(method === 'mailto' ? 'contact.mail' : 'contact.phone')}</p>
      {!readOnly && (
        <button type="button" onClick={() => openMethods(method)}>
          {t('contact.catalog')} →
        </button>
      )}
    </section>
  )
}
