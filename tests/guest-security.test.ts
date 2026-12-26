import { describe, expect, it } from 'vitest'
import { consentBroker } from '../src/main/consent'
import { guestManager, isPrivateHost } from '../src/main/guest'

it('invalidates pending authorization even when the same page switches debug identity', () => {
  const revision = consentBroker.revision
  guestManager.identityChanged()
  expect(consentBroker.revision).toBeGreaterThan(revision)
})

it('keeps authorization only when a higher-priority pair is still selected', () => {
  const manager = new (guestManager.constructor as new () => typeof guestManager)()
  let revoked = 0
  manager.setAccountCookieProvider(() => 'tool-marker')
  manager.on('identityChanged', () => revoked++)
  manager.setDebugIdentityOptions({ preferGuestSession: () => true })
  Object.assign(manager, {
    guestCookieEnv: 'feishu',
    guestCookieDomain: '.accounts.feishu.cn',
    guestCookieHeader: 'previous',
    scheduleGuestCookieRefresh: () => {}
  })
  const revision = consentBroker.revision
  manager['passportCookieChanged']('accounts.larksuite.com')
  expect(revoked).toBe(0)
  manager['passportCookieChanged']('.feishu.cn')
  manager['passportCookieChanged']('passport.feishu.cn')
  expect(revoked).toBe(2)
  expect(consentBroker.revision).toBe(revision)
  expect(manager['guestCookieHeader']).toBe('previous')
  expect(manager['passportHeader']()).toBe('previous')
  manager['passportCookieChanged']('accounts.feishu.cn')
  expect(manager['guestCookieHeader']).toBeNull()
  expect(manager['passportHeader']()).toBeNull()
  manager.setDebugIdentityOptions({ preferGuestSession: () => false })
  expect(manager['passportHeader']()).toBe('tool-marker')
  manager.setDebugIdentityOptions({ preferGuestSession: () => true })
  expect(consentBroker.revision).toBe(revision + 1)
  // The primary pair can have disappeared. No exemption while a read is pending.
  manager['passportCookieChanged']('.feishu.cn')
  expect(consentBroker.revision).toBe(revision + 2)
})

describe('guest certificate exception scope', () => {
  it('accepts only actual loopback and private IP addresses', () => {
    for (const host of [
      '127.0.0.1',
      '127.255.255.255',
      '10.0.0.1',
      '10.255.255.255',
      '172.16.0.1',
      '172.31.255.255',
      '192.168.0.1',
      '0.0.0.0',
      '::1',
      '[::1]'
    ]) {
      expect(isPrivateHost(host), host).toBe(true)
    }
  })

  it('does not mistake public hostnames or adjacent IPv4 ranges for private addresses', () => {
    for (const host of [
      '127.attacker.example',
      '10.attacker.example',
      '172.16.attacker.example',
      '192.168.attacker.example',
      '172.15.255.255',
      '172.32.0.1',
      '192.167.255.255',
      '192.169.0.1'
    ]) {
      expect(isPrivateHost(host), host).toBe(false)
    }
  })

  it('keeps explicit local development hostnames in scope', () => {
    expect(isPrivateHost('localhost')).toBe(true)
    expect(isPrivateHost('app.localhost')).toBe(true)
    expect(isPrivateHost('devbox.local')).toBe(true)
    expect(isPrivateHost('not-local.example')).toBe(false)
  })
})
