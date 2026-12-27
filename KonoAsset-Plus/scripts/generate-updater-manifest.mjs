#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
import {
  containsPlaceholder,
  validateUpdaterConfig,
} from './verify-updater-config.mjs'

const RFC3339_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/

export { containsPlaceholder }

export function normalizeVersion(tagOrVersion) {
  const trimmed = String(tagOrVersion ?? '').trim()
  const normalized = trimmed.replace(/^v/i, '')
  if (!normalized || /\s/.test(normalized)) {
    throw new Error(`Invalid release version: "${tagOrVersion}"`)
  }
  return normalized
}

export function validateDownloadUrl(url) {
  const trimmed = String(url ?? '').trim()
  if (!trimmed) {
    throw new Error('Download URL must not be empty')
  }
  let parsed
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error(`Invalid download URL: "${trimmed}"`)
  }
  if (parsed.protocol !== 'https:') {
    throw new Error(`Download URL must use https://: "${trimmed}"`)
  }
  const lower = trimmed.toLowerCase()
  if (lower.includes('konoasset.dev') || lower.includes('siloneco/konoasset')) {
    throw new Error(`Download URL must not point to upstream KonoAsset: "${trimmed}"`)
  }
  if (containsPlaceholder(trimmed)) {
    throw new Error(`Download URL contains a placeholder value: "${trimmed}"`)
  }
  return trimmed
}

export function validateSignature(signature) {
  const trimmed = String(signature ?? '').trim()
  if (!trimmed) {
    throw new Error('Updater signature (.sig) must not be empty')
  }
  if (/[\r\n]/.test(trimmed)) {
    throw new Error('Updater signature (.sig) must be a single-line value')
  }
  return trimmed
}

export function validateManifest(manifest) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new Error('Manifest must be a JSON object')
  }
  normalizeVersion(manifest.version)
  if (typeof manifest.notes !== 'string') {
    throw new Error('Manifest "notes" must be a string')
  }
  if (typeof manifest.pub_date !== 'string' || !RFC3339_UTC_RE.test(manifest.pub_date)) {
    throw new Error(`Manifest "pub_date" must be RFC 3339 UTC: "${manifest.pub_date}"`)
  }
  const platforms = manifest.platforms
  if (!platforms || typeof platforms !== 'object' || Array.isArray(platforms)) {
    throw new Error('Manifest "platforms" must be an object')
  }
  const win = platforms['windows-x86_64']
  if (!win || typeof win !== 'object' || Array.isArray(win)) {
    throw new Error('Manifest must contain "platforms.windows-x86_64"')
  }
  validateSignature(win.signature)
  validateDownloadUrl(win.url)
  return manifest
}

export function findSignedInstaller(bundleDir) {
  if (!fs.existsSync(bundleDir)) {
    throw new Error(`Bundle directory not found: ${bundleDir}`)
  }
  const entries = fs.readdirSync(bundleDir).sort()
  const installers = entries.filter((name) => name.toLowerCase().endsWith('.exe'))
  if (installers.length !== 1) {
    throw new Error(
      `Expected exactly 1 NSIS installer (.exe) in ${bundleDir}, found ${installers.length}`,
    )
  }
  const installerName = installers[0]
  const installerPath = path.join(bundleDir, installerName)
  const sigPath = `${installerPath}.sig`
  if (!fs.existsSync(sigPath)) {
    throw new Error(
      `Missing updater signature file "${path.basename(sigPath)}". Refusing to generate unsigned latest.json.`,
    )
  }
  const signature = validateSignature(fs.readFileSync(sigPath, 'utf8'))
  return { installerName, installerPath, sigPath, signature }
}

export function generateUpdaterManifest({
  tag,
  repository,
  bundleDir,
  outputPath,
  tauriConfPath,
  notes,
  pubDate,
}) {
  const repo = String(repository ?? '').trim()
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
    throw new Error(`Invalid GitHub repository identifier: "${repository}"`)
  }
  const lowerRepo = repo.toLowerCase()
  if (lowerRepo === 'siloneco/konoasset' || containsPlaceholder(repo)) {
    throw new Error(`Refusing repository for updater manifest: "${repo}"`)
  }
  const tagName = String(tag ?? '').trim()
  if (!tagName) {
    throw new Error('Release tag is required')
  }
  const version = normalizeVersion(tagName)

  if (tauriConfPath) {
    const conf = JSON.parse(fs.readFileSync(tauriConfPath, 'utf8'))
    const confVersion = normalizeVersion(conf.version)
    if (confVersion !== version) {
      throw new Error(
        `Tag version "${version}" does not match tauri.conf.json version "${confVersion}"`,
      )
    }
    validateUpdaterConfig(conf, { strict: true, expectedRepo: repo })
  }

  const { installerName, signature } = findSignedInstaller(bundleDir)
  const encodedTag = encodeURIComponent(tagName)
  const encodedInstaller = encodeURIComponent(installerName)
  const downloadUrl = validateDownloadUrl(
    `https://github.com/${repo}/releases/download/${encodedTag}/${encodedInstaller}`,
  )

  const resolvedPubDate = pubDate ?? new Date().toISOString().replace(/\.\d{3}Z$/, 'Z')
  const manifest = validateManifest({
    version,
    notes: notes ?? `See GitHub Release notes for ${tagName}`,
    pub_date: resolvedPubDate,
    platforms: {
      'windows-x86_64': {
        signature,
        url: downloadUrl,
      },
    },
  })

  if (outputPath) {
    fs.mkdirSync(path.dirname(outputPath), { recursive: true })
    const serialized = `${JSON.stringify(manifest, null, 2)}\n`
    validateManifest(JSON.parse(serialized))
    fs.writeFileSync(outputPath, serialized, 'utf8')
  }
  return manifest
}

function parseCliArgs(argv) {
  const args = {}
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i]
    if (!key.startsWith('--')) {
      throw new Error(`Unexpected argument: ${key}`)
    }
    const val = argv[i + 1]
    if (val === undefined || val.startsWith('--')) {
      throw new Error(`Missing value for ${key}`)
    }
    args[key.slice(2)] = val
    i += 1
  }
  return args
}

const isDirectExecution =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))

if (isDirectExecution) {
  try {
    const args = parseCliArgs(process.argv.slice(2))
    const manifest = generateUpdaterManifest({
      tag: args.tag,
      repository: args.repo,
      bundleDir: args['bundle-dir'],
      outputPath: args.output,
      tauriConfPath: args['tauri-conf'],
      notes: args.notes,
      pubDate: args['pub-date'],
    })
    console.log(
      `Generated and validated updater manifest for v${manifest.version} -> ${args.output}`,
    )
  } catch (err) {
    console.error(`ERROR: ${err instanceof Error ? err.message : String(err)}`)
    process.exit(1)
  }
}
