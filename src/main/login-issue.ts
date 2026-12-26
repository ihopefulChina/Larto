import type { LoginIssue } from '@shared/account'
import { HttpError } from './http'
import { navigationIssue } from './network-log'
import type { RustSidecarClient } from './rust-sidecar'

export async function loginIssue(
  cause: unknown,
  client?: Pick<RustSidecarClient, 'request'>
): Promise<LoginIssue> {
  if (!(cause instanceof Error)) return 'unknown'
  const code =
    'code' in cause && typeof cause.code === 'string'
      ? cause.code
      : cause.message.startsWith('net::')
        ? cause.message.slice(5)
        : ''
  if (code === 'ACCOUNT_WRITE_FAILED') return 'storage'
  if (code === 'LOGIN_TIMEOUT' || cause.name === 'AbortError') return 'timeout'
  const status =
    cause instanceof HttpError &&
    Number.isInteger(cause.status) &&
    cause.status >= 400 &&
    cause.status <= 599
      ? cause.status
      : null
  const issue = await navigationIssue(code, status, client)
  switch (issue) {
    case 'offline':
    case 'dns':
    case 'proxy':
    case 'certificate':
    case 'connection':
    case 'timeout':
    case 'server':
    case 'rateLimit':
      return issue
    default:
      return 'unknown'
  }
}
