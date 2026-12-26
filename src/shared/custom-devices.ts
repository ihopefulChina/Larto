import { DEVICES, guestViewport, LOCAL_DEVICE_PROFILES, type DeviceProfile } from './devices'

export interface CustomDevice {
  id: string
  baseId: string
  name: string
  width: number
  height: number
  dpr: number
}

export const CUSTOM_LIMIT = 20
export const MOBILE_TEMPLATES = DEVICES.filter((d) => d.platform !== 'pc')

export function deviceError(row: CustomDevice, records: readonly CustomDevice[]) {
  if (
    typeof row.id !== 'string' ||
    !/^custom-[a-f0-9]{32}$/.test(row.id) ||
    !MOBILE_TEMPLATES.some((d) => d.id === row.baseId)
  )
    return 'custom.template'
  if (
    typeof row.name !== 'string' ||
    !row.name ||
    row.name.trim() !== row.name ||
    row.name.length > 32 ||
    /[\u0000-\u001f\u007f-\u009f]/.test(row.name)
  )
    return 'custom.invalidName'
  if (records.some((d) => d.id !== row.id && d.name === row.name)) return 'custom.duplicate'
  if (!Number.isInteger(row.width) || row.width < 240 || row.width > 2048)
    return 'custom.invalidWidth'
  if (!Number.isInteger(row.height) || row.height < 320 || row.height > 2560)
    return 'custom.invalidHeight'
  if (row.height < row.width) return 'custom.portrait'
  if (
    !Number.isFinite(row.dpr) ||
    row.dpr < 1 ||
    row.dpr > 4 ||
    Math.round(row.dpr * 1000) / 1000 !== row.dpr
  )
    return 'custom.invalidDpr'
  return null
}

export function normalizeCustomDevices(input: unknown) {
  const list: CustomDevice[] = []
  if (Array.isArray(input))
    for (const record of input) {
      if (!record || typeof record !== 'object' || Object.keys(record).length !== 6) continue
      const { id, baseId, name, width, height, dpr } = record
      const row = { id, baseId, name, width, height, dpr }
      if (!deviceError(row, list) && !list.some((d) => d.id === id)) list.push(row)
      if (list.length === CUSTOM_LIMIT) break
    }
  return list
}

export function customProfile(row: CustomDevice): DeviceProfile {
  const template = LOCAL_DEVICE_PROFILES.find((p) => p.device.id === row.baseId)!
  const device = { ...template.device, ...row }
  return { device, viewport: guestViewport(device), userAgents: template.userAgents }
}
