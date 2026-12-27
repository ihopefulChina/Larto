import { accessTopics, type AccessMethod, type AccessTrace } from '@shared/jsapi-access'
import { openMethods } from '@/jsapi/catalog'
import { useT } from '@/store/app'

export function AccessReference({ method }: { method: AccessMethod }) {
  const t = useT()
  return (
    <>
      <p data-access-guide={method}>{t(`access.${accessTopics[method]}`)}</p>
      {method === 'authorize' && <p>{t('access.scope')}</p>}
      {method === 'getUserInfo' && <p>{t('access.credentials')}</p>}
      {method === 'startDeviceCredential' && <p>{t('access.authContent')}</p>}
    </>
  )
}

export function AccessDetails({
  trace,
  readOnly,
  source
}: {
  readOnly?: boolean
  trace: AccessTrace
  source: 'fixed' | 'rule' | 'pageRule'
}) {
  const t = useT()
  const { method, input, platform } = trace
  const field =
    method === 'authorize'
      ? 'scope'
      : method === 'startDeviceCredential'
        ? 'authContent'
        : undefined
  return (
    <section className="accessDetails" data-platform={platform} data-source={source}>
      {field && input !== 'text' && (
        <p className="accessWarning" data-field={field}>
          <code>{field}</code> · {t('access.required')}
        </p>
      )}
      {method === 'startDeviceCredential' && platform === 'pc' && (
        <p className="accessWarning">{t('access.pc')}</p>
      )}
      {source === 'fixed' ? (
        <p>{t(`access.${accessTopics[method]}`)}</p>
      ) : (
        <p>
          {t(`trace.hint.${source}`)} {t('access.rule')}
        </p>
      )}
      {method === 'getUserInfo' && input === 'supplied' && (
        <p className="accessWarning">{t('access.credentials')}</p>
      )}
      {!readOnly && (
        <button type="button" onClick={() => openMethods(method)}>
          {t('methods.title')} →
        </button>
      )}
    </section>
  )
}
