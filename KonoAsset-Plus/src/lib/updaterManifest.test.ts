import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'

const here = path.dirname(fileURLToPath(import.meta.url))
const scriptPath = path.resolve(
  here,
  '../../scripts/generate-updater-manifest.mjs',
)
const HTTPS_PREFIX = ['https', '://'].join('')
const HTTP_PREFIX = ['http', '://'].join('')
const TEST_REPO = 'konoassetsplus/KonoAssetsPlus_AllInOne'
const TEST_ENDPOINT = `${HTTPS_PREFIX}github.com/${TEST_REPO}/releases/latest/download/latest.json`

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kap-updater-manifest-'))
  tempDirs.push(dir)
  return dir
}

const TEST_PUBKEY = Buffer.from(
  'untrusted comment: minisign public key: 0123456789ABCDEF\nRWQf6LRCGA9i53mlYecO4IzT51TGPpvWucNSCh1CBM0QTaLn73Y7GFO3\n',
  'utf8',
).toString('base64')
const verifyConfigScriptPath = path.resolve(
  here,
  '../../scripts/verify-updater-config.mjs',
)

function writeValidTauriConf(
  dir: string,
  overrides: Record<string, unknown> = {},
): string {
  const confPath = path.join(dir, 'tauri.conf.json')
  const base = {
    version: '0.1.0-beta.3',
    bundle: {
      createUpdaterArtifacts: true,
    },
    plugins: {
      updater: {
        pubkey: TEST_PUBKEY,
        endpoints: [TEST_ENDPOINT],
      },
    },
    ...overrides,
  }
  fs.writeFileSync(confPath, JSON.stringify(base, null, 2), 'utf8')
  return confPath
}

function runGenerator(
  args: string[],
): { ok: true; stdout: string } | { ok: false; stderr: string } {
  try {
    const stdout = execFileSync(process.execPath, [scriptPath, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    return { ok: true, stdout }
  } catch (err) {
    const stderr =
      err && typeof err === 'object' && 'stderr' in err
        ? String((err as { stderr?: unknown }).stderr ?? '')
        : String(err)
    return { ok: false, stderr }
  }
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('generate-updater-manifest.mjs (REL-01)', () => {
  it('generates and validates a Tauri Updater latest.json from signed NSIS artifacts', () => {
    const dir = makeTempDir()
    const bundleDir = path.join(dir, 'nsis')
    fs.mkdirSync(bundleDir, { recursive: true })
    fs.writeFileSync(
      path.join(bundleDir, 'KonoAsset+Plus_0.1.0-beta.3_x64-setup.exe'),
      'exe',
    )
    fs.writeFileSync(
      path.join(bundleDir, 'KonoAsset+Plus_0.1.0-beta.3_x64-setup.exe.sig'),
      'dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZQo=\n',
    )
    const confPath = writeValidTauriConf(dir)
    const outputPath = path.join(dir, 'out', 'latest.json')

    const res = runGenerator([
      '--tag',
      'v0.1.0-beta.3',
      '--repo',
      TEST_REPO,
      '--bundle-dir',
      bundleDir,
      '--tauri-conf',
      confPath,
      '--pub-date',
      '2026-12-25T07:30:00Z',
      '--output',
      outputPath,
    ])
    expect(res.ok).toBe(true)
    const manifest = JSON.parse(fs.readFileSync(outputPath, 'utf8'))
    expect(manifest).toEqual({
      version: '0.1.0-beta.3',
      notes: 'See GitHub Release notes for v0.1.0-beta.3',
      pub_date: '2026-12-25T07:30:00Z',
      platforms: {
        'windows-x86_64': {
          signature: 'dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZQo=',
          url: `${HTTPS_PREFIX}github.com/${TEST_REPO}/releases/download/v0.1.0-beta.3/KonoAsset%2BPlus_0.1.0-beta.3_x64-setup.exe`,
        },
      },
    })
  })

  it('refuses to generate latest.json when .sig is missing or empty', () => {
    const dir = makeTempDir()
    const bundleDir = path.join(dir, 'nsis')
    fs.mkdirSync(bundleDir, { recursive: true })
    fs.writeFileSync(
      path.join(bundleDir, 'KonoAsset+Plus_0.1.0-beta.3_x64-setup.exe'),
      'exe',
    )
    const confPath = writeValidTauriConf(dir)
    const outputPath = path.join(dir, 'latest.json')

    const missingSig = runGenerator([
      '--tag',
      'v0.1.0-beta.3',
      '--repo',
      TEST_REPO,
      '--bundle-dir',
      bundleDir,
      '--tauri-conf',
      confPath,
      '--output',
      outputPath,
    ])
    expect(missingSig.ok).toBe(false)
    expect(fs.existsSync(outputPath)).toBe(false)

    fs.writeFileSync(
      path.join(bundleDir, 'KonoAsset+Plus_0.1.0-beta.3_x64-setup.exe.sig'),
      '   \n',
    )
    const emptySig = runGenerator([
      '--tag',
      'v0.1.0-beta.3',
      '--repo',
      TEST_REPO,
      '--bundle-dir',
      bundleDir,
      '--tauri-conf',
      confPath,
      '--output',
      outputPath,
    ])
    expect(emptySig.ok).toBe(false)
    expect(fs.existsSync(outputPath)).toBe(false)
  })

  it('rejects upstream siloneco/KonoAsset, placeholders, non-HTTPS endpoints, and version mismatch', () => {
    const dir = makeTempDir()
    const bundleDir = path.join(dir, 'nsis')
    fs.mkdirSync(bundleDir, { recursive: true })
    fs.writeFileSync(
      path.join(bundleDir, 'KonoAsset+Plus_0.1.0-beta.3_x64-setup.exe'),
      'exe',
    )
    fs.writeFileSync(
      path.join(bundleDir, 'KonoAsset+Plus_0.1.0-beta.3_x64-setup.exe.sig'),
      'valid-signature-line',
    )
    const confPath = writeValidTauriConf(dir)
    const outputPath = path.join(dir, 'latest.json')

    const upstreamRepo = runGenerator([
      '--tag',
      'v0.1.0-beta.3',
      '--repo',
      'siloneco/KonoAsset',
      '--bundle-dir',
      bundleDir,
      '--tauri-conf',
      confPath,
      '--output',
      outputPath,
    ])
    expect(upstreamRepo.ok).toBe(false)
    expect(fs.existsSync(outputPath)).toBe(false)

    const placeholderRepo = runGenerator([
      '--tag',
      'v0.1.0-beta.3',
      '--repo',
      'YOUR_OWNER/YOUR_REPO',
      '--bundle-dir',
      bundleDir,
      '--tauri-conf',
      confPath,
      '--output',
      outputPath,
    ])
    expect(placeholderRepo.ok).toBe(false)

    const versionMismatch = runGenerator([
      '--tag',
      'v9.9.9',
      '--repo',
      TEST_REPO,
      '--bundle-dir',
      bundleDir,
      '--tauri-conf',
      confPath,
      '--output',
      outputPath,
    ])
    expect(versionMismatch.ok).toBe(false)

    const badEndpointConf = writeValidTauriConf(dir, {
      plugins: {
        updater: {
          pubkey: TEST_PUBKEY,
          endpoints: [`${HTTP_PREFIX}insecure.local/latest.json`],
        },
      },
    })
    const nonHttps = runGenerator([
      '--tag',
      'v0.1.0-beta.3',
      '--repo',
      TEST_REPO,
      '--bundle-dir',
      bundleDir,
      '--tauri-conf',
      badEndpointConf,
      '--output',
      outputPath,
    ])
    expect(nonHttps.ok).toBe(false)
    expect(fs.existsSync(outputPath)).toBe(false)
  })

  it('署名を無効にした手動配布用の設定では更新マニフェストを生成しない', () => {
    const dir = makeTempDir()
    const manualConfPath = writeValidTauriConf(dir, {
      bundle: { createUpdaterArtifacts: false },
      plugins: { updater: { pubkey: '', endpoints: [] } },
    })
    const conf = JSON.parse(fs.readFileSync(manualConfPath, 'utf8'))
    const bundleDir = path.join(dir, 'nsis')
    fs.mkdirSync(bundleDir, { recursive: true })
    fs.writeFileSync(
      path.join(bundleDir, `KonoAsset+Plus_${conf.version}_x64-setup.exe`),
      'exe',
    )
    fs.writeFileSync(
      path.join(bundleDir, `KonoAsset+Plus_${conf.version}_x64-setup.exe.sig`),
      'dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZQo=\n',
    )
    const outputPath = path.join(dir, 'latest.json')
    const res = runGenerator([
      '--tag',
      `v${conf.version}`,
      '--repo',
      TEST_REPO,
      '--bundle-dir',
      bundleDir,
      '--tauri-conf',
      manualConfPath,
      '--output',
      outputPath,
    ])
    expect(res.ok).toBe(false)
    expect(fs.existsSync(outputPath)).toBe(false)
  })

  it('verify-updater-config.mjs validates fail-closed, strict signed, and rejects secrets/placeholders/upstream', () => {
    const runVerify = (args: string[]) => {
      try {
        const stdout = execFileSync(
          process.execPath,
          [verifyConfigScriptPath, ...args],
          {
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
          },
        )
        return { ok: true, stdout }
      } catch (err) {
        const stderr =
          err && typeof err === 'object' && 'stderr' in err
            ? String((err as { stderr?: unknown }).stderr ?? '')
            : String(err)
        return { ok: false, stderr }
      }
    }

    const repoConfPath = path.resolve(
      here,
      '../../src-backend/tauri/tauri.conf.json',
    )
    const repoConf = JSON.parse(fs.readFileSync(repoConfPath, 'utf8'))
    expect(repoConf.plugins.updater.endpoints).toEqual([
      `${HTTPS_PREFIX}github.com/Mao-yakisugi/KonoAssetsPlus/releases/download/updater-manifests/{channel}.json`,
    ])
    expect(runVerify(['--tauri-conf', repoConfPath]).ok).toBe(true)
    const releaseRepo = 'Mao-yakisugi/KonoAssetsPlus'
    expect(
      runVerify([
        '--strict',
        '--tauri-conf',
        repoConfPath,
        '--repo',
        releaseRepo,
      ]).ok,
    ).toBe(true)
    expect(
      runVerify(['--strict', '--tauri-conf', repoConfPath, '--repo', TEST_REPO])
        .ok,
    ).toBe(false)

    const dir = makeTempDir()
    const manual = writeValidTauriConf(dir, {
      bundle: { createUpdaterArtifacts: false },
      plugins: { updater: { pubkey: '', endpoints: [] } },
    })
    expect(runVerify(['--tauri-conf', manual]).ok).toBe(true)
    expect(runVerify(['--strict', '--tauri-conf', manual]).ok).toBe(false)
    for (const [flag, pubkey, endpoints] of [
      [undefined, '', []],
      ['false', '', []],
      [false, undefined, []],
      [false, ' ', []],
      [false, '', undefined],
      [false, '', [TEST_ENDPOINT]],
      [false, TEST_PUBKEY, []],
      [true, '', []],
    ]) {
      const invalid = writeValidTauriConf(dir, {
        bundle: { createUpdaterArtifacts: flag },
        plugins: { updater: { pubkey, endpoints } },
      })
      expect(runVerify(['--tauri-conf', invalid]).ok).toBe(false)
    }
    const validConf = writeValidTauriConf(dir)
    expect(
      runVerify(['--strict', '--tauri-conf', validConf, '--repo', TEST_REPO])
        .ok,
    ).toBe(true)

    const secretPubkey = Buffer.from(
      'untrusted comment: minisign encrypted secret key\nRWRTY01234567890123456789012345678901234567890123456\n',
      'utf8',
    ).toString('base64')
    const leakedSecretConf = writeValidTauriConf(dir, {
      plugins: {
        updater: { pubkey: secretPubkey, endpoints: [TEST_ENDPOINT] },
      },
    })
    expect(runVerify(['--strict', '--tauri-conf', leakedSecretConf]).ok).toBe(
      false,
    )

    for (const badEndpoint of [
      `${HTTPS_PREFIX}releases.konoasset.dev/latest.json`,
      `${HTTPS_PREFIX}releases.konoasset.dev./latest.json`,
      `${HTTPS_PREFIX}github.com/siloneco%2fKonoAsset/releases/latest/download/latest.json`,
      `${HTTPS_PREFIX}github.com/siloneco%252fKonoAsset/releases/latest/download/latest.json`,
      `${HTTPS_PREFIX}github.com/siloneco//KonoAsset/releases/latest/download/latest.json`,
      `${HTTPS_PREFIX}github.com/siloneco/konoasset-plus/releases/latest/download/latest.json`,
      `${HTTPS_PREFIX}updates.example.org/your%255Frepo/latest.json`,
    ]) {
      const upstreamConf = writeValidTauriConf(dir, {
        plugins: {
          updater: {
            pubkey: TEST_PUBKEY,
            endpoints: [badEndpoint],
          },
        },
      })
      expect(runVerify(['--tauri-conf', upstreamConf]).ok).toBe(false)
    }
  })
})
