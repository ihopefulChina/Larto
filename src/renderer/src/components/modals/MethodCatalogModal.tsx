import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { findDeviceProfile } from '@shared/devices'
import { NETWORK_LISTENERS, type JsapiHandlerKind } from '@shared/jsapi'
import { JSAPI_MOCKS } from '@shared/jsapi-mocks'
import {
  conditionLabel,
  sdkCondition,
  eventTarget,
  type CatalogEvent,
  findMethods,
  sdkTarget,
  type MethodEntry
} from '@shared/jsapi-catalog'
import {
  initialEventSearch,
  initialMethodSearch,
  useMethodCatalog,
  usePreviewRoute
} from '@/jsapi/catalog'
import { isAccessMock } from '@shared/jsapi-access'
import { AccessReference } from '../AccessDetails'
import { ContactReference } from '../ContactDetails'
import { accessTargets, contactTarget, topicKeywords } from '@/jsapi/method-search'
import { traceRoute } from '@/jsapi/trace'
import { invoke } from '@/lib/bridge'
import { useApp, useT, revealTab } from '@/store/app'
import { useSimulator, currentMockOrigin } from '@/store/simulator'
import { beginRule, useMockDraft } from '@/store/mock-editor'
import { Modal } from '../Modal'
import { SearchIcon } from '../icons'
import '../../styles/method-catalog.css'

const tabs = ['all', 'auth', 'main', 'shell', 'dynamic', 'fixed', 'events'] as const
type Tab = (typeof tabs)[number]
type CatalogRow = MethodEntry & { event?: CatalogEvent }
const rowName = (row: CatalogRow) => row.event?.name ?? row.method
function category({ group }: MethodEntry): Tab {
  return group === 'auth' || group === 'main' || group === 'shell' || group === 'fixed'
    ? group
    : 'dynamic'
}
function statusOf(row: MethodEntry, handler: JsapiHandlerKind, pc: boolean) {
  if (row.group === 'auth') return 'auth'
  if (handler === 'mock') return Object.hasOwn(JSAPI_MOCKS, row.method) ? 'fixed' : 'off'
  if (
    pc &&
    (row.group === 'scan' ||
      row.method === 'enableAccelerometer' ||
      NETWORK_LISTENERS.has(row.method))
  )
    return 'unsupported'
  return handler
}
type Status = ReturnType<typeof statusOf>
function explanation(row: MethodEntry, route: Status, position: boolean) {
  if (row.method === 'config') return 'signature'
  if (row.method === 'requestAccess') return 'access'
  if (row.method === 'requestAuthCode') return 'code'
  if (route === 'off') return 'scanOff'
  if (route === 'unsupported') return 'pc'
  if (row.method === 'enableAccelerometer') return 'motion'
  if (row.method === 'showToast') return 'toast'
  if (row.method === 'hideToast') return 'hide'
  if (row.method === 'showLoading' || row.method === 'hideLoading') return 'directLoading'
  if (row.group === 'accelerometer') return 'motionDirect'
  if (row.group === 'orientation') {
    if (route !== 'shell') return 'orientFixed'
    return row.method === 'device.screen.lockViewOrientation' ? 'orientPhone' : 'orientUnlock'
  }
  if (row.group === 'network') return 'only'
  if (
    !position &&
    ['device.geolocation.get', 'device.geolocation.start', 'getLocation', 'loadLocation'].includes(
      row.method
    )
  )
    return 'positionMissing'
  if (row.method === 'startLocationUpdate' && route === 'shell' && !position)
    return 'locationMissing'
  if (route === 'fixed') return 'fallback'
  return route === 'main' ? 'host' : 'device'
}

export function MethodCatalogModal() {
  const t = useT()
  const catalog = useMethodCatalog()
  const classify = usePreviewRoute()
  const device = useApp((s) => findDeviceProfile(s.deviceProfiles, s.settings.deviceId).device)
  const pc = device.platform === 'pc'
  const rules = useApp((s) => s.settings.mockRules)
  const position = useApp((s) => !!s.settings.mockLocation)
  const draft = useMockDraft((s) => !!s.form || !!s.raw)
  const [query, setQuery] = useState(initialMethodSearch)
  const [selectedTab, setTab] = useState<Tab | null>(() => (initialEventSearch() ? 'events' : null))
  const [selected, setSelected] = useState('')
  const [sdk, setSdk] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const target = sdkTarget(catalog.entries, query)
  const status = (row: MethodEntry) => statusOf(row, classify(row.method), pc)
  const pathLabel = (s: Status) => (s === 'off' ? t('methods.off') : t(`trace.route.${s}`))
  const names = (row: MethodEntry) => {
    const path = traceRoute(row.method, classify(row.method))
    return [
      t(`methods.${row.group}`),
      t(`trace.route.${path}`),
      row.contact || isAccessMock(row.method)
        ? topicKeywords(row)
        : row.topic
          ? t(`methods.${row.topic}Feature`)
          : '',
      ...(row.contact?.fields.map(([name]) => name) ?? []),
      row.method === 'enableAccelerometer' ? t('methods.accelerometer') : ''
    ].join(' ')
  }
  // "dial" is an exact shortcut for makePhoneCall, but also a prefix of "dialog".
  const lookup = contactTarget(catalog.entries, query) ?? query
  const access = accessTargets(catalog.entries, query)
  const matches = access.length ? access : findMethods(catalog.entries, lookup, names)
  const exact = eventTarget(catalog.entries, query)
  const events = catalog.entries
    .flatMap((r) => (r.events ?? []).map((event) => ({ ...r, event })))
    .sort((a, b) => a.event.name.localeCompare(b.event.name, 'en'))
    .filter(({ event, ...r }) => {
      if (access.length) return false
      if (exact) return exact.event.name === event.name
      const line = [
        event.name,
        event.listen,
        event.remove,
        r.method,
        ...r.sdk,
        names(r),
        t('methods.events'),
        t(`methods.${event.name}` as const)
      ]
        .join(' ')
        .toLowerCase()
      return lookup
        .trim()
        .toLowerCase()
        .replace(/\(\)$/, '')
        .split(/\s+/)
        .every((word) => line.includes(word))
    })
  // Exact bridge names (including network registration) keep their normal
  // actions. Partial listener searches should not offer a rule for another API.
  const key = query.trim().toLowerCase()
  const listenerSearch =
    !!events.length &&
    !target &&
    !catalog.entries.some((item) => item.method.toLowerCase() === key) &&
    (!!exact || !matches.length || /^(tt\.)?o(n|ff)/.test(key))
  const tab = selectedTab ?? (listenerSearch ? 'events' : 'all')
  const rows: CatalogRow[] =
    tab === 'events' ? events : matches.filter((r) => tab === 'all' || category(r) === tab)
  const index = Math.max(
    0,
    rows.findIndex((row) => rowName(row) === selected)
  )
  const row = rows[index]
  const event = row?.event
  const route = row && status(row)
  const alias = row?.sdk.find((name) => name === (sdk || target?.name)) ?? row?.sdk[0]
  const condition = alias ? sdkCondition(alias) : undefined
  const site = useSimulator(currentMockOrigin)
  const count = rules.filter(
    (rule) => rule.enable && rule.apiName === row?.method && (!rule.origin || rule.origin === site)
  ).length
  const choose = (name: string) => {
    setSelected(name)
    setSdk('')
  }
  const search = (text: string, group?: Tab) => {
    setQuery(text)
    choose('')
    setTab(group ?? null)
  }
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      input.current?.focus()
      input.current?.select()
    })
    return () => cancelAnimationFrame(frame)
  }, [])
  useLayoutEffect(() => {
    list.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' })
  }, [index, tab, query])
  const close = () => {
    if (useApp.getState().modal === 'methods') useApp.getState().openModal(null)
  }
  const copy = async (name: string) => {
    try {
      await invoke('app:copyText', name)
      useApp.getState().showToast(t('preview.copied'))
    } catch {
      useApp.getState().showToast(t('preview.copyFailed'))
    }
  }
  return (
    <Modal title={t('methods.title')} className="methodCatalog" width={810}>
      <header className="methodsHeader" data-source={catalog.source}>
        <label>
          <SearchIcon aria-hidden />
          <input
            ref={input}
            type="search"
            value={query}
            onChange={(e) => search(e.target.value)}
            role="combobox"
            aria-controls="methodList"
            aria-expanded
            aria-autocomplete="list"
            aria-activedescendant={row ? 'method-item-' + index : undefined}
            aria-label={t('methods.search')}
            placeholder={t('methods.search')}
            autoComplete="off"
            spellCheck={false}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || !rows.length) return
              const next = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
              if (next) {
                e.preventDefault()
                choose(rowName(rows[(index + rows.length + next) % rows.length]!))
              }
            }}
          />
        </label>
        <span>{device.name}</span>
      </header>
      <div className="methodTabs" role="group" aria-label={t('methods.title')}>
        {tabs.map((k) => (
          <button
            key={k}
            data-group={k}
            aria-pressed={k === tab}
            onClick={() => {
              setTab(k)
              choose('')
            }}
          >
            {t(`methods.${k}`)}{' '}
            <span>
              {k === 'events'
                ? events.length
                : k === 'all'
                  ? matches.length
                  : matches.filter((r) => category(r) === k).length}
            </span>
          </button>
        ))}
      </div>
      <div className="methodGrid">
        <div
          id="methodList"
          ref={list}
          role="listbox"
          aria-label={t(tab === 'events' ? 'methods.events' : 'methods.bridge')}
        >
          {rows.map((item, i) => (
            <button
              type="button"
              id={'method-item-' + i}
              role="option"
              key={rowName(item)}
              tabIndex={i === index ? 0 : -1}
              aria-selected={i === index}
              data-bridge={item.event ? undefined : item.method}
              data-event={item.event?.name}
              onClick={() => choose(rowName(item))}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || !['ArrowDown', 'ArrowUp'].includes(e.key)) return
                e.preventDefault()
                const j = (i + rows.length + (e.key === 'ArrowDown' ? 1 : -1)) % rows.length
                choose(rowName(rows[j]!))
                document.getElementById('method-item-' + j)?.focus()
              }}
            >
              <code title={rowName(item)}>{rowName(item)}</code>
              {item.event ? (
                <span>{item.event.listen ? 'SDK' : 'DOM'}</span>
              ) : (
                <span data-path={status(item)}>{pathLabel(status(item))}</span>
              )}
            </button>
          ))}
        </div>
        {event && row ? (
          <section
            className="methodDetails"
            key={'event-' + event.name}
            data-event={event.name}
            aria-live="polite"
          >
            <div className="methodLabel">
              {t('methods.eventName')}
              <button onClick={() => void copy(event.name)}>{t('methods.copyEvent')}</button>
            </div>
            <h3>{event.name}</h3>
            {event.listen && (
              <>
                <div className="methodLabel">{t('methods.listen')}</div>
                <div className="sdkChoices">
                  {[event.listen, event.remove].map(
                    (name) =>
                      name && (
                        <button key={name} data-listener={name} onClick={() => void copy(name)}>
                          <code>{name}</code>
                          <span>{t('methods.copyListener')}</span>
                        </button>
                      )
                  )}
                </div>
              </>
            )}
            <div className="methodDefault">
              <strong>{t('methods.trigger')}</strong>
              <p>{t(`methods.${event.name}` as const)}</p>
              <div className="methodLabel">
                {t('methods.related')}
                <button onClick={() => search(row.method, 'all')}>
                  <code>{row.method}</code>
                </button>
              </div>
            </div>
            <p>{t('methods.eventNote')}</p>
            <div className="methodActions">
              <button className="btn" onClick={() => search(row.method, 'all')}>
                {t('methods.seeMethod')}
              </button>
              <button
                className="btn primary"
                onClick={() => {
                  close()
                  useApp.setState({ focusJsapiMethod: { event: event.name } })
                  void revealTab('jsapi')
                }}
              >
                {t('methods.seeEvents')}
              </button>
            </div>
          </section>
        ) : row && route ? (
          <section
            className="methodDetails"
            key={row.method}
            data-method={row.method}
            aria-live="polite"
          >
            <div className="methodLabel">
              {t('methods.bridge')}
              <button onClick={() => void copy(row.method)}>{t('methods.copy')}</button>
            </div>
            <h3>{row.method}</h3>
            {alias ? (
              <>
                <div className="methodLabel">{t('methods.sdk')}</div>
                <div className="sdkChoices">
                  {row.sdk.map((name) => {
                    const filter = sdkCondition(name)
                    return (
                      <button
                        key={name}
                        data-call={name}
                        aria-pressed={name === alias}
                        onClick={() => setSdk(name)}
                      >
                        <code>{name}</code>
                        {filter && <code>{conditionLabel(filter)}</code>}
                      </button>
                    )
                  })}
                </div>
                {row.callbacks && (
                  <p className="methodCallbacks" data-callbacks={row.callbacks}>
                    {t(`methods.${row.callbacks}`)}
                  </p>
                )}
              </>
            ) : (
              <p>{t('methods.direct')}</p>
            )}
            {row.events && (
              <div className="sdkChoices">
                <div className="methodLabel">{t('methods.events')}</div>
                {row.events.map((e) => (
                  <button
                    key={e.name}
                    data-event-link={e.name}
                    onClick={() => search(e.name, 'events')}
                  >
                    <code>{e.name}</code>
                    <span>→</span>
                  </button>
                ))}
              </div>
            )}
            <div className="methodDefault">
              <div className="methodLabel">
                {t('methods.route')}
                <b data-path={route}>{pathLabel(route)}</b>
              </div>
              {category(row) === 'dynamic' && <strong>{t(`methods.${row.group}`)}</strong>}
              {isAccessMock(row.method) ? (
                <AccessReference method={row.method} />
              ) : row.contact ? (
                <ContactReference spec={row.contact} method={row.method} pc={pc} copy={copy} />
              ) : (
                <p>{t(`methods.${explanation(row, route, position)}`)}</p>
              )}
              {row.group === 'accelerometer' && (
                <button className="methodLink" onClick={() => search('enableAccelerometer')}>
                  {t('methods.legacy')}
                </button>
              )}
              {count > 0 && route !== 'auth' && (
                <p>{t('methods.custom').replace('{n}', String(count))}</p>
              )}
            </div>
            <div className="methodActions">
              <button
                className="btn"
                onClick={() => {
                  close()
                  useApp.setState({ focusJsapiMethod: condition && alias ? alias : row.method })
                  void revealTab('jsapi')
                }}
              >
                {t('methods.calls')}
              </button>
              {route !== 'auth' && (
                <button
                  className="btn primary"
                  onClick={() => {
                    close()
                    beginRule(null, row.method, condition)
                  }}
                >
                  {t(draft ? 'methods.draft' : 'methods.create')}
                </button>
              )}
            </div>
          </section>
        ) : (
          <div className="methodsEmpty" role="status">
            <strong>{t('methods.miss')}</strong>
            <p>{t('methods.missDetail')}</p>
          </div>
        )}
      </div>
      <p className="methodFoot">{t('methods.note')}</p>
    </Modal>
  )
}
