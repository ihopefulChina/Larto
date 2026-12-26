import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { translate } from '@shared/i18n'
import {
  PcPreviewFeedback,
  type PcFeedback
} from '../src/renderer/src/components/PcPreviewFeedback'

function render(feedback: PcFeedback, lang: 'zh-CN' | 'en-US' = 'zh-CN') {
  return renderToStaticMarkup(
    createElement(PcPreviewFeedback, {
      feedback,
      t: (key) => translate(lang, key),
      networkSettings: vi.fn()
    })
  )
}

it('does not send the user back to sign-in on a rejected preview', () => {
  const denied = render({ reason: 'rejected', hint: 'account', httpStatus: 401 })
  expect(denied).toContain('HTTP 401')
  expect(denied).toContain('账号和租户')
  expect(denied).not.toContain('重新登录')
  expect(denied).not.toContain('重复')
  expect(render({ reason: 'signedOut' })).toContain('重新登录')
})

it('distinguishes an unsent preview from one with unknown delivery', () => {
  const blocked = render({ reason: 'rejected', hint: 'proxySetup' })
  expect(blocked).toContain('尚未发送')
  expect(blocked).toContain('打开网络设置')
  expect(blocked).not.toContain('重复')
  const lost = render({ reason: 'unconfirmed', hint: 'proxy' })
  expect(lost).toContain('打开网络设置')
  expect(lost).toContain('重复')
  const unavailable = render({ reason: 'unconfirmed', hint: 'server', httpStatus: 503 }, 'en-US')
  expect(unavailable).toContain('HTTP 503')
  expect(unavailable).toContain('gateway')
  expect(unavailable).toContain(translate('en-US', 'preview.unconfirmed'))
  expect(unavailable).not.toContain('button')
  expect(render({ reason: 'opened' })).toContain('role="status"')
  expect(render({ reason: 'sent' })).toContain('已发送')
})
