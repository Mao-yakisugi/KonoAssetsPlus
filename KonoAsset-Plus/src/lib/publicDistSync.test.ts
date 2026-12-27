import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

function sha256(filePath: string): string {
  return crypto
    .createHash('sha256')
    .update(fs.readFileSync(filePath))
    .digest('hex')
    .toUpperCase()
}

function collectFilesRecursive(baseDir: string, currentDir = baseDir, acc: string[] = []): string[] {
  for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
    const fullPath = path.join(currentDir, entry.name)
    if (entry.isDirectory()) {
      collectFilesRecursive(baseDir, fullPath, acc)
    } else if (entry.isFile()) {
      acc.push(path.relative(baseDir, fullPath))
    }
  }
  return acc
}

describe('public/ and dist/ sync', () => {
  it('matches SHA-256 for all files under public/ when dist/ is present', () => {
    const projectRoot = path.resolve(import.meta.dirname, '..', '..')
    const publicDir = path.join(projectRoot, 'public')
    const distDir = path.join(projectRoot, 'dist')

    const publicFiles = collectFilesRecursive(publicDir).sort()
    expect(publicFiles.length).toBeGreaterThan(0)

    if (fs.existsSync(distDir)) {
      for (const rel of publicFiles) {
        const publicFile = path.join(publicDir, rel)
        const distFile = path.join(distDir, rel)
        expect(fs.existsSync(distFile), `Missing dist/${rel}`).toBe(true)
        expect(sha256(distFile), `SHA-256 mismatch for ${rel}`).toBe(sha256(publicFile))
      }
    }
  })
})
