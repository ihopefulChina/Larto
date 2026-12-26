import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { translate } from '@shared/i18n'
import { SessionNotice } from '../src/renderer/src/components/SessionNotice'
import { TenantChoices, type TenantChoice } from '../src/renderer/src/components/TenantChoices'

function notice(problem: Parameters<typeof SessionNotice>[0]['problem'], syncFailed = false) {
  return renderToStaticMarkup(
    createElement(SessionNotice, {
      problem,
      syncFailed,
      issue: null,
      t: (key) => translate('zh-CN', key),
      login: vi.fn(),
      sync: vi.fn(),
      retry: vi.fn()
    })
  )
}

it('keeps the local save and page sync actions separate when both need attention', () => {
  const both = notice('stale', true)
  expect(both).toContain('重启可能恢复原账号')
  expect(both).toContain('重试保存')
  expect(both).toContain('重新同步')
  expect(both).not.toContain('重新清理')
  expect(both).not.toContain('重新登录')
  const local = notice('memoryOnly')
  expect(local).toContain('重试保存')
  expect(local).not.toContain('重试恢复')
  expect(local).not.toContain('重新同步')
  expect(local).not.toContain('原账号')
})

it('shows only the relevant retry for a missing key, an already cleared session, or a cleanup failure', () => {
  expect(notice('locked')).toContain('重试恢复')
  expect(notice('unprotected')).not.toContain('重试恢复')
  expect(notice('unprotected')).toContain('重新登录')
  expect(notice('both')).toContain('重新清理')
  expect(notice('both')).not.toContain('重试保存')
  expect(notice('sync', true)).toContain('重新同步')
})

it('distinguishes the current, inactive and incomplete options without publishing the row key', () => {
  const rows = ['current', 'inactive', 'incomplete', 'available', 'available', 'available'].map(
    (status, i) => ({
      userId: 'private-key-' + i,
      name: i ? 'Option ' + i : '',
      avatar: '',
      status
    })
  ) as TenantChoice[]
  const render = (items: TenantChoice[], busy: 'switch' | 'refresh' | null) =>
    renderToStaticMarkup(
      createElement(TenantChoices, {
        t: (key) => translate('zh-CN', key),
        rows: items,
        busy,
        message: null,
        refresh: vi.fn(),
        choose: vi.fn()
      })
    )
  const menu = render(rows, null)
  expect(menu).toContain('搜索租户')
  expect(menu).toContain('未命名租户')
  expect(menu).toContain('需登录')
  expect(menu).toContain('缺少凭据')
  expect(menu).not.toContain('private-key')
  expect(menu.match(/disabled=""/g)).toHaveLength(3)
  expect(render(rows, 'refresh').match(/disabled=""/g)).toHaveLength(7)
  expect(render(rows, 'switch')).toContain('正在切换租户')
  expect(render(rows.slice(0, 3), null)).not.toContain('搜索租户')
})
