import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, renameSync, rmSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const platform = { darwin: 'mac', win32: 'win', linux: 'linux' }[process.platform]
const requested = process.argv[2] ?? platform
if (!platform || requested !== platform || (platform !== 'mac' && process.arch !== 'x64')) {
  throw new Error(
    `Build ${requested} packages on a matching native runner (macOS or x64 Windows/Linux)`
  )
}

const targets = {
  mac: { arm64: 'aarch64-apple-darwin', x64: 'x86_64-apple-darwin' },
  win: { x64: 'x86_64-pc-windows-msvc' },
  linux: { x64: 'x86_64-unknown-linux-gnu' }
}
const binary = platform === 'win' ? 'larto-sidecar.exe' : 'larto-sidecar'
const targetDir = resolve(root, process.env.CARGO_TARGET_DIR || 'rust/target')
const options = { cwd: root, stdio: 'inherit' }

for (const [arch, target] of Object.entries(targets[platform])) {
  if (platform === 'mac') execFileSync('rustup', ['target', 'add', target], options)
  execFileSync(
    'cargo',
    [
      'build',
      '--locked',
      '--release',
      '--manifest-path',
      'rust/Cargo.toml',
      '--target-dir',
      targetDir,
      '--target',
      target,
      '-p',
      'larto-sidecar'
    ],
    options
  )
  const destination = resolve(root, 'build/sidecar', platform, arch, binary)
  mkdirSync(dirname(destination), { recursive: true })
  // Replacing an already executed Mach-O in place can make macOS kill the next launch.
  const staged = `${destination}.${process.pid}.tmp`
  try {
    copyFileSync(resolve(targetDir, target, 'release', binary), staged)
    if (platform !== 'win') chmodSync(staged, 0o755)
    renameSync(staged, destination)
  } finally {
    rmSync(staged, { force: true })
  }
  console.log(`Staged ${target} sidecar at ${destination}`)
}
