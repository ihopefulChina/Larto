import { isAuthHttpError, type AuthNetwork } from '@shared/jsapi-diagnostics'
import { HttpError } from './http'
import { transportIssue } from './network-log'

// Distinguish actual transport failures from similarly numbered platform errors.
// Never forward a URL, response body or arbitrary error message to the inspector.
export function authNetworkIssue(error: unknown): AuthNetwork | undefined {
  if (error instanceof HttpError) return isAuthHttpError(error.status) ? error.status : undefined
  if (!(error instanceof Error)) return
  if (error.name === 'AbortError' || error.name === 'TimeoutError') return 'timeout'
  const code = 'code' in error ? error.code : /^net::(ERR_[A-Z_]+)(?:\s|$)/.exec(error.message)?.[1]
  const issue = transportIssue(code)
  if (issue !== 'restrictedPort' && issue !== 'redirectLimit') return issue
}
