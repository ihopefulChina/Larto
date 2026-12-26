import { setTimeout as sleep } from 'node:timers/promises'

const targets = {
  mac: { arm64: 'aarch64-apple-darwin', x64: 'x86_64-apple-darwin' },
  win: { x64: 'x86_64-pc-windows-msvc' },
  linux: { x64: 'x86_64-unknown-linux-gnu' }
}

// CI already ran cargo test with the host toolchain. A Mac package still
// needs both targets, even when Node is running under Rosetta.
export function sidecarTargets(platform, arch, requested = platform) {
  const nativeOnly = requested === '--native'
  const supported = targets[platform]
  if (!supported || !Object.hasOwn(supported, arch) || (!nativeOnly && requested !== platform)) {
    throw new Error(
      `Build ${requested} packages on a matching native runner (macOS or x64 Windows/Linux)`
    )
  }
  return Object.entries(supported)
    .filter(([cpu]) => !nativeOnly || cpu === arch)
    .map(([cpu, target]) => ({ arch: cpu, target, install: platform === 'mac' && !nativeOnly }))
}

// rustup keeps partial downloads. Do not retry missing executables, signals,
// cargo failures or any of the package verification steps.
export async function addTarget(install, wait = sleep) {
  for (const delay of [2000, 5000]) {
    try {
      return install()
    } catch (error) {
      if (error.status !== 1) throw error
      console.warn(`Retrying rustup target add in ${delay / 1000}s`)
      await wait(delay)
    }
  }
  return install()
}
