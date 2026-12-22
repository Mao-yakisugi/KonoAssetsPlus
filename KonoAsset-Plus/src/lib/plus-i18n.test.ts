import { describe, expect, it } from 'vitest'
import { formatPlusMessage, normalizePlusLocale } from './plus-i18n'

describe('plus-i18n', () => {
  it('normalizes language codes to the 5 supported Plus locales', () => {
    expect(normalizePlusLocale('ja-JP')).toBe('ja')
    expect(normalizePlusLocale('en-US')).toBe('en')
    expect(normalizePlusLocale('en-GB')).toBe('en')
    expect(normalizePlusLocale('zh-CN')).toBe('zh-CN')
    expect(normalizePlusLocale('zh-TW')).toBe('zh-TW')
    expect(normalizePlusLocale('ko-KR')).toBe('ko')
  })

  it('translates box and sort UI labels across languages without Japanese leftovers', () => {
    expect(formatPlusMessage('zh-CN', 'box.label')).toBe('分组盒')
    expect(formatPlusMessage('zh-CN', 'sortPopover.heading')).toContain('关联搜索')
    expect(formatPlusMessage('en', 'box.label')).toBe('Boxes')
    expect(formatPlusMessage('ko', 'box.label')).toBe('박스')
    expect(formatPlusMessage('zh-TW', 'box.label')).toBe('分組盒')
    expect(formatPlusMessage('ja', 'box.label')).toBe('ボックス')
  })
})
