import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { syncPlus } from './bundle-plus.mjs'

syncPlus()

const rootDir = path.resolve(import.meta.dirname, '..')
const publicDir = path.join(rootDir, 'public')
const distDir = path.join(rootDir, 'dist')

function sha256(filePath) {
  const hash = crypto.createHash('sha256')
  hash.update(fs.readFileSync(filePath))
  return hash.digest('hex').toUpperCase()
}

function collectFilesRecursive(baseDir, currentDir = baseDir, acc = []) {
  const entries = fs.readdirSync(currentDir, { withFileTypes: true })
  for (const entry of entries) {
    const fullPath = path.join(currentDir, entry.name)
    if (entry.isDirectory()) {
      collectFilesRecursive(baseDir, fullPath, acc)
    } else if (entry.isFile()) {
      const relPosix = path
        .relative(baseDir, fullPath)
        .split(path.sep)
        .join('/')
      acc.push({ relPosix, fullPath })
    }
  }
  return acc
}

if (!fs.existsSync(publicDir) || !fs.statSync(publicDir).isDirectory()) {
  console.error(
    `[verify-public-dist-sync] Missing source directory: ${publicDir}`,
  )
  process.exit(1)
}
if (!fs.existsSync(distDir) || !fs.statSync(distDir).isDirectory()) {
  console.error(
    `[verify-public-dist-sync] Missing built directory: ${distDir} (run "pnpm build" first)`,
  )
  process.exit(1)
}

const publicFiles = collectFilesRecursive(publicDir).sort((a, b) =>
  a.relPosix.localeCompare(b.relPosix),
)

if (publicFiles.length === 0) {
  console.error(`[verify-public-dist-sync] No files found under ${publicDir}`)
  process.exit(1)
}

const errors = []

for (const { relPosix, fullPath: publicFile } of publicFiles) {
  const distFile = path.join(distDir, ...relPosix.split('/'))
  if (!fs.existsSync(distFile) || !fs.statSync(distFile).isFile()) {
    errors.push(
      `Missing in dist/: dist/${relPosix} (source: public/${relPosix})`,
    )
    continue
  }
  const publicHash = sha256(publicFile)
  const distHash = sha256(distFile)
  if (publicHash !== distHash) {
    errors.push(
      `SHA-256 mismatch for ${relPosix}:\n  public/${relPosix}: ${publicHash}\n  dist/${relPosix}:   ${distHash}`,
    )
  }
}

if (errors.length > 0) {
  console.error(
    `[verify-public-dist-sync] FAILED (${errors.length}/${publicFiles.length} file(s) out of sync):\n${errors.join('\n')}\nRun "pnpm build" in KonoAsset-Plus to synchronize dist/.`,
  )
  process.exit(1)
}

console.log(
  `[verify-public-dist-sync] OK: all ${publicFiles.length} file(s) under public/ match dist/ (SHA-256 verified)`,
)
