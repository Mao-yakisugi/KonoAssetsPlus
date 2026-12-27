#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'

export const PLACEHOLDER_TOKENS = [
  'your_pubkey',
  'your_owner',
  'your_repo',
  'replace_with_owner',
  'replace_with_repo',
  'replace_with_konoasset_plus',
  'replace_with',
  'placeholder',
  'changeme',
  'example.com',
]

const SECRET_KEY_INDICATORS = [
  'minisign encrypted secret key',
  'minisign secret key',
  '-----begin',
  'private key',
  'tauri_signing_private_key',
]

function percentDecodeOnce(input) {
  return String(input ?? '').replace(/%([0-9a-fA-F]{2})/g, (_, hex) =>
    String.fromCharCode(Number.parseInt(hex, 16)),
  )
}

function normalizeVariants(value) {
  const variants = []
  let current = String(value ?? '').toLowerCase()
  for (let depth = 0; depth <= 3; depth += 1) {
    variants.push(current)
    if (depth === 3) break
    const decoded = percentDecodeOnce(current).toLowerCase()
    if (decoded === current) break
    current = decoded
  }
  return variants
}

export function containsPlaceholder(value) {
  return normalizeVariants(value).some((variant) =>
    PLACEHOLDER_TOKENS.some((token) => variant.includes(token)),
  )
}

export function containsUpstreamReference(value) {
  for (const variant of normalizeVariants(value)) {
    if (variant.includes('konoasset.dev') || variant.includes('siloneco/konoasset')) {
      return true
    }
    const segments = variant.split(/[/\\?#&=]+/).filter(Boolean)
    for (let i = 0; i + 1 < segments.length; i += 1) {
      if (segments[i] === 'siloneco' && segments[i + 1].startsWith('konoasset')) {
        return true
      }
    }
  }
  try {
    const parsed = new URL(String(value ?? '').trim())
    const host = parsed.hostname.replace(/\.+$/, '').toLowerCase()
    if (host === 'konoasset.dev' || host.endsWith('.konoasset.dev')) {
      return true
    }
  } catch {
    // non-URL strings (e.g. serialized config) are checked via variants above
  }
  return false
}

export function looksLikePrivateKey(value) {
  const raw = String(value ?? '').trim()
  if (!raw) return false
  const lower = raw.toLowerCase()
  if (SECRET_KEY_INDICATORS.some((token) => lower.includes(token))) {
    return true
  }
  try {
    const decoded = Buffer.from(raw, 'base64').toString('utf8').toLowerCase()
    if (SECRET_KEY_INDICATORS.some((token) => decoded.includes(token))) {
      return true
    }
  } catch {
    // ignore decode errors here; validated separately
  }
  return false
}

export function validateMinisignPubkey(pubkey) {
  const trimmed = String(pubkey ?? '').trim()
  if (!trimmed) {
    throw new Error('plugins.updater.pubkey is missing or empty')
  }
  if (containsPlaceholder(trimmed)) {
    throw new Error('plugins.updater.pubkey contains a placeholder value')
  }
  if (looksLikePrivateKey(trimmed)) {
    throw new Error('plugins.updater.pubkey appears to contain a private/secret key; refusing')
  }
  if (/[\r\n]/.test(trimmed)) {
    throw new Error('plugins.updater.pubkey must be a single-line base64 string')
  }
  if (!/^[A-Za-z0-9+/=]+$/.test(trimmed)) {
    throw new Error('plugins.updater.pubkey must be valid base64')
  }
  const decoded = Buffer.from(trimmed, 'base64').toString('utf8')
  const lines = decoded
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  if (
    lines.length !== 2 ||
    !lines[0].toLowerCase().startsWith('untrusted comment:') ||
    !lines[1].startsWith('RW') ||
    lines[1].length < 40
  ) {
    throw new Error(
      'plugins.updater.pubkey must be a base64-encoded Minisign public key (2 lines: untrusted comment + RW... key)',
    )
  }
  return trimmed
}

export function validateUpdaterEndpoint(url, { expectedRepo } = {}) {
  const trimmed = String(url ?? '').trim()
  if (!trimmed) {
    throw new Error('Updater endpoint URL must not be empty')
  }
  if (containsUpstreamReference(trimmed)) {
    throw new Error(`Updater endpoint must not point to upstream KonoAsset: "${trimmed}"`)
  }
  if (containsPlaceholder(trimmed)) {
    throw new Error(`Updater endpoint contains a placeholder value: "${trimmed}"`)
  }
  const probeUrl = trimmed
    .replaceAll('{{target}}', 'windows')
    .replaceAll('{{arch}}', 'x86_64')
    .replaceAll('{{current_version}}', '0.1.0')
    .replaceAll('{channel}', 'stable')
  let parsed
  try {
    parsed = new URL(probeUrl)
  } catch {
    throw new Error(`Invalid updater endpoint URL: "${trimmed}"`)
  }
  if (parsed.protocol !== 'https:') {
    throw new Error(`Updater endpoint must use https://: "${trimmed}"`)
  }
  if (!parsed.pathname.toLowerCase().endsWith('.json')) {
    throw new Error(`Updater endpoint must point to a .json manifest: "${trimmed}"`)
  }
  if (expectedRepo) {
    const repo = String(expectedRepo).trim().toLowerCase()
    if (
      parsed.hostname.toLowerCase() === 'github.com' &&
      !parsed.pathname.toLowerCase().startsWith(`/${repo}/`)
    ) {
      throw new Error(
        `Updater endpoint "${trimmed}" does not match expected repository "${expectedRepo}"`,
      )
    }
  }
  return trimmed
}

export function validateUpdaterConfig(conf, { strict = false, expectedRepo = '' } = {}) {
  if (!conf || typeof conf !== 'object' || Array.isArray(conf)) {
    throw new Error('tauri.conf.json must be a JSON object')
  }
  const rawSerialized = JSON.stringify(conf)
  if (containsUpstreamReference(rawSerialized)) {
    throw new Error('tauri.conf.json must not contain upstream siloneco/KonoAsset or konoasset.dev references')
  }

  const createArtifacts = conf.bundle?.createUpdaterArtifacts
  if (typeof createArtifacts !== 'boolean') {
    throw new Error('tauri.conf.json bundle.createUpdaterArtifacts must be an explicit boolean')
  }
  const rawPubkey = conf.plugins?.updater?.pubkey
  if (typeof rawPubkey !== 'string') {
    throw new Error('tauri.conf.json plugins.updater.pubkey must be a string')
  }
  const pubkey = rawPubkey.trim()
  const endpoints = conf.plugins?.updater?.endpoints

  if (pubkey && looksLikePrivateKey(pubkey)) {
    throw new Error('tauri.conf.json plugins.updater.pubkey appears to contain a private key')
  }
  if (pubkey && containsPlaceholder(pubkey)) {
    throw new Error('tauri.conf.json plugins.updater.pubkey contains a placeholder value')
  }
  if (Array.isArray(endpoints)) {
    for (const ep of endpoints) {
      if (containsPlaceholder(ep)) {
        throw new Error(`tauri.conf.json plugins.updater.endpoints contains a placeholder value: "${ep}"`)
      }
      if (containsUpstreamReference(ep)) {
        throw new Error(`tauri.conf.json plugins.updater.endpoints references upstream KonoAsset: "${ep}"`)
      }
    }
  }

  const requireSigned = Boolean(strict || createArtifacts)
  if (!requireSigned) {
    // Fail-closed disabled state: both pubkey and endpoints must remain empty.
    if (rawPubkey !== '') {
      throw new Error(
        'tauri.conf.json has non-empty plugins.updater.pubkey while bundle.createUpdaterArtifacts is false',
      )
    }
    if (!Array.isArray(endpoints) || endpoints.length !== 0) {
      throw new Error(
        'tauri.conf.json must keep plugins.updater.endpoints as [] while bundle.createUpdaterArtifacts is false',
      )
    }
    return { mode: 'fail-closed-disabled', pubkey: '', endpoints: [] }
  }

  if (!createArtifacts) {
    throw new Error('tauri.conf.json bundle.createUpdaterArtifacts must be true for signed releases')
  }
  const validPubkey = validateMinisignPubkey(pubkey)
  if (!Array.isArray(endpoints) || endpoints.length === 0) {
    throw new Error('tauri.conf.json plugins.updater.endpoints is missing or empty')
  }
  const validEndpoints = endpoints.map((ep) => validateUpdaterEndpoint(ep, { expectedRepo }))
  return { mode: 'signed-enabled', pubkey: validPubkey, endpoints: validEndpoints }
}

function parseCliArgs(argv) {
  const args = { strict: false }
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i]
    if (key === '--strict') {
      args.strict = true
      continue
    }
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
  process.argv[1] &&
  path.resolve(process.argv[1]) ===
    path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))

if (isDirectExecution) {
  try {
    const args = parseCliArgs(process.argv.slice(2))
    const defaultConf = path.resolve(
      path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')),
      '../src-backend/tauri/tauri.conf.json',
    )
    const confPath = path.resolve(args['tauri-conf'] ?? defaultConf)
    const conf = JSON.parse(fs.readFileSync(confPath, 'utf8'))
    const envStrict = /^(1|true|yes)$/i.test(String(process.env.KAP_ENFORCE_UPDATER_CONFIG ?? '').trim())
    const result = validateUpdaterConfig(conf, {
      strict: args.strict || envStrict,
      expectedRepo: args.repo ?? '',
    })
    console.log(`Updater config verified (${result.mode}): ${confPath}`)
  } catch (err) {
    console.error(`ERROR: ${err instanceof Error ? err.message : String(err)}`)
    process.exit(1)
  }
}
