#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const scriptDir = path.dirname(
  new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'),
)
const repoRoot = path.resolve(scriptDir, '../..')
const extRoot = path.join(repoRoot, 'KonoAsset-Ext')
const bridgeRoot = path.join(extRoot, 'rust-bridge')
const sharedRoot = path.join(repoRoot, 'shared', 'bridge_security')
// config.rs・manifest.rs・http/policy.rs が #[path] で参照するファイルは個別の欠落も検出する。
const requiredSharedSources = [
  'config_keys.rs',
  'origin.rs',
  'plugin_id.rs',
  'ports.rs',
  'safe_path.rs',
  'secrets.rs',
  'win_acl.rs',
]
const syncScript = path.join(bridgeRoot, 'sync_bridge.ps1')
const builtExe = path.join(
  bridgeRoot,
  'target',
  'x86_64-pc-windows-msvc',
  'release',
  'KonoAsset-Bridge.exe',
)
const bundledExe = path.join(extRoot, 'KonoAsset-Bridge.exe')
const staleDupExe = path.join(bridgeRoot, 'KonoAsset-Bridge.exe')

function sha256File(filePath) {
  const hash = crypto.createHash('sha256')
  hash.update(fs.readFileSync(filePath))
  return hash.digest('hex').toUpperCase()
}

function getLatestSourceMtimeMs(dirPath, suffix = '') {
  let latest = 0
  if (!fs.existsSync(dirPath)) return latest
  const stack = [dirPath]
  while (stack.length > 0) {
    const current = stack.pop()
    const entries = fs.readdirSync(current, { withFileTypes: true })
    for (const entry of entries) {
      const fullPath = path.join(current, entry.name)
      if (entry.isDirectory()) {
        stack.push(fullPath)
      } else if (entry.isFile() && entry.name.endsWith(suffix)) {
        const stat = fs.statSync(fullPath)
        if (stat.mtimeMs > latest) latest = stat.mtimeMs
      }
    }
  }
  return latest
}

export function checkBridgeFreshness() {
  const reasons = []
  if (fs.existsSync(staleDupExe)) {
    reasons.push(`Stale duplicate exists at ${staleDupExe}`)
  }
  if (!fs.existsSync(bundledExe)) {
    reasons.push(`Bundled bridge executable missing at ${bundledExe}`)
  }
  if (!fs.existsSync(builtExe)) {
    reasons.push(`Release bridge executable missing at ${builtExe}`)
  }
  if (reasons.length > 0) {
    return { fresh: false, reasons, sha256: null }
  }

  let latestSourceMtime = getLatestSourceMtimeMs(path.join(bridgeRoot, 'src'))
  if (!fs.statSync(sharedRoot, { throwIfNoEntry: false })?.isDirectory()) {
    reasons.push(`Shared bridge source directory missing at ${sharedRoot}`)
  } else {
    for (const name of requiredSharedSources) {
      const file = path.join(sharedRoot, name)
      if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) {
        reasons.push(`Required shared bridge source missing at ${file}`)
      }
    }
    latestSourceMtime = Math.max(
      latestSourceMtime,
      getLatestSourceMtimeMs(sharedRoot, '.rs'),
    )
  }
  for (const manifest of ['Cargo.toml', 'Cargo.lock', 'build.rs']) {
    const p = path.join(bridgeRoot, manifest)
    if (fs.existsSync(p)) {
      const mtime = fs.statSync(p).mtimeMs
      if (mtime > latestSourceMtime) latestSourceMtime = mtime
    }
  }
  const embeddedGuide = path.join(repoRoot, 'docs', 'extension-setup-guide.html')
  if (fs.existsSync(embeddedGuide)) {
    const mtime = fs.statSync(embeddedGuide).mtimeMs
    if (mtime > latestSourceMtime) latestSourceMtime = mtime
  }
  // リリース版 KonoAsset-Bridge.exe は KonoAsset-Ext/extension/ 配下を include_bytes! で内蔵するため更新監視に含める
  const embeddedExtensionDir = path.join(repoRoot, 'KonoAsset-Ext', 'extension')
  if (fs.statSync(embeddedExtensionDir, { throwIfNoEntry: false })?.isDirectory()) {
    latestSourceMtime = Math.max(
      latestSourceMtime,
      getLatestSourceMtimeMs(embeddedExtensionDir),
    )
  }

  const builtMtime = fs.statSync(builtExe).mtimeMs
  const bundledMtime = fs.statSync(bundledExe).mtimeMs
  if (builtMtime < latestSourceMtime) {
    reasons.push('Release KonoAsset-Bridge.exe is older than rust-bridge or shared/bridge_security sources')
  }
  if (bundledMtime < latestSourceMtime) {
    reasons.push('Bundled KonoAsset-Ext/KonoAsset-Bridge.exe is older than rust-bridge or shared/bridge_security sources')
  }

  const builtHash = sha256File(builtExe)
  const bundledHash = sha256File(bundledExe)
  if (builtHash !== bundledHash) {
    reasons.push(
      `SHA-256 mismatch between release (${builtHash}) and bundled (${bundledHash}) KonoAsset-Bridge.exe`,
    )
  }

  return {
    fresh: reasons.length === 0,
    reasons,
    sha256: bundledHash,
  }
}

function runSyncScript() {
  if (process.platform !== 'win32') {
    throw new Error('sync_bridge.ps1 requires Windows to build KonoAsset-Bridge.exe')
  }
  execFileSync(
    'powershell',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', syncScript],
    {
      cwd: repoRoot,
      stdio: 'inherit',
    },
  )
}

const isDirectExecution =
  process.argv[1] &&
  path.resolve(process.argv[1]) ===
    path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))

if (isDirectExecution) {
  const args = new Set(process.argv.slice(2))
  const shouldSync = args.has('--sync')
  try {
    let status = checkBridgeFreshness()
    if (!status.fresh && shouldSync) {
      console.log(`KonoAsset-Bridge.exe sync required: ${status.reasons.join('; ')}`)
      runSyncScript()
      status = checkBridgeFreshness()
    }
    if (!status.fresh) {
      console.error(
        `ERROR: KonoAsset-Bridge.exe freshness/integrity check failed:\n- ${status.reasons.join('\n- ')}`,
      )
      process.exit(1)
    }
    console.log(`KonoAsset-Bridge.exe verified fresh and synced (SHA256: ${status.sha256})`)
  } catch (err) {
    console.error(`ERROR: ${err instanceof Error ? err.message : String(err)}`)
    process.exit(1)
  }
}
