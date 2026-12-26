import { loginProgress } from '../src/renderer/src/lib/login-progress'
import { describe, expect, it } from 'vitest'
import {
  accountTransition,
  canCommitAccountWork,
  canStartAccountRefresh
} from '../src/main/account-work'

const secrets = { session: 'a' }

describe('canCommitAccountWork', () => {
  it('allows a still-current signed-in refresh to persist its own secrets', () => {
    expect(
      canCommitAccountWork({
        startedGeneration: 3,
        currentGeneration: 3,
        startedSecrets: secrets,
        currentSecrets: secrets,
        status: 'signedIn'
      })
    ).toBe(true)
  })

  it('rejects a refresh that finished after logout, login, or a tenant switch', () => {
    expect(
      canCommitAccountWork({
        startedGeneration: 1,
        currentGeneration: 2,
        startedSecrets: secrets,
        currentSecrets: secrets,
        status: 'signedIn'
      })
    ).toBe(false)
    expect(
      canCommitAccountWork({
        startedGeneration: 1,
        currentGeneration: 1,
        startedSecrets: secrets,
        currentSecrets: { session: 'b' },
        status: 'signedIn'
      })
    ).toBe(false)
    expect(
      canCommitAccountWork({
        startedGeneration: 1,
        currentGeneration: 1,
        startedSecrets: secrets,
        currentSecrets: secrets,
        status: 'signedOut'
      })
    ).toBe(false)
    expect(
      canCommitAccountWork({
        startedGeneration: 1,
        currentGeneration: 1,
        startedSecrets: secrets,
        currentSecrets: secrets,
        status: 'signingIn'
      })
    ).toBe(false)
  })
})

describe('canStartAccountRefresh', () => {
  it('starts only when a signed-in or expired session already has secrets', () => {
    expect(canStartAccountRefresh({ status: 'signedIn', hasSecrets: true })).toBe(true)
    expect(canStartAccountRefresh({ status: 'expired', hasSecrets: true })).toBe(true)
  })

  it('does not bump work when login is open or there is no session', () => {
    expect(canStartAccountRefresh({ status: 'signingIn', hasSecrets: true })).toBe(false)
    expect(canStartAccountRefresh({ status: 'signedOut', hasSecrets: false })).toBe(false)
    expect(canStartAccountRefresh({ status: 'signedIn', hasSecrets: false })).toBe(false)
  })
})

it('keeps the guest identity on a login prompt, but never on explicit logout or a cookie change', () => {
  const out = { status: 'signedOut' } as const
  const waiting = { status: 'signingIn', stage: 'waiting' } as const
  expect(accountTransition(out, waiting, false, true)).toBe('prompt')
  expect(accountTransition(waiting, out, false, true)).toBe('prompt')
  expect(accountTransition(waiting, out, false, false)).toBe('identity')
  expect(accountTransition(out, waiting, true, true)).toBe('identity')
  expect(accountTransition(out, out, false, false)).toBe('sync')
})

it('offers sign-in focus only for a visible window and cancellation only before commit', () => {
  expect(loginProgress({ status: 'signedOut' })).toBeNull()
  for (const stage of ['preparing', 'waiting', 'confirming', 'syncing'] as const) {
    const progress = loginProgress({ status: 'signingIn', stage })
    expect(progress?.focus).toBe(stage === 'waiting')
    expect(progress?.cancel).toBe(stage !== 'syncing')
    expect(progress?.hint).toBe(stage === 'waiting' ? 'preview.signingIn' : 'login.' + stage)
  }
})
