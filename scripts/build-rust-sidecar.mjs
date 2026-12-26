import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, renameSync, rmSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { sidecarTargets, addTarget } from './sidecar-targets.mjs'

const root = resolve(import.meta.dirname, '..')
const platform = { darwin: 'mac', win32: 'win', linux: 'linux' }[process.platform]
const targets = sidecarTargets(platform, process.arch, process.argv[2])
const binary = platform === 'win' ? 'larto-sidecar.exe' : 'larto-sidecar'
const targetDir = resolve(root, process.env.CARGO_TARGET_DIR || 'rust/target')
const options = { cwd: root, stdio: 'inherit' }

for (const { arch, target, install } of targets) {
  if (install) await addTarget(() => execFileSync('rustup', ['target', 'add', target], options))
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
