import { WEBSITE_URL } from '@shared/constants'
import { invoke } from '@/lib/bridge'
import { useApp, useT } from '@/store/app'

export function RosettaHint() {
  const t = useT()
  const translated = useApp((state) => state.info?.rosetta)
  if (!translated) return null
  const url = WEBSITE_URL + '?download=mac-arm64#downloads'
  return (
    <p className="rosettaHint">
      {t('about.rosetta')}{' '}
      <a
        href={url}
        onClick={(event) => {
          event.preventDefault()
          void invoke('app:openExternal', url).catch(() =>
            useApp.getState().showToast(t('app.browserError'))
          )
        }}
      >
        {t('about.nativeMac')}
      </a>
    </p>
  )
}
