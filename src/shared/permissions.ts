export const permissionScopes = [
  'media:video',
  'media:audio',
  'geolocation',
  'notifications',
  'clipboard-read',
  'clipboard-write',
  'fullscreen',
  'pointerLock'
] as const

export type SitePermission = (typeof permissionScopes)[number]
export type PermissionChange =
  { scope: SitePermission; state: 'deny' | 'ask' } | { scope: 'all'; state: 'ask' }

export interface SitePermissions {
  origin: string
  source: 'Rust' | 'TypeScript'
  rows: { scope: SitePermission; state: 'allow' | 'deny' | 'ask' | 'pending' }[]
}
