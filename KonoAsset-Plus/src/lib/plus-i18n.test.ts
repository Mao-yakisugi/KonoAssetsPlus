import React from 'react'
import { describe, expect, it } from 'vitest'
import { renderHook } from '@testing-library/react'
import {
  LocalizationContext,
  type LocalizationContextType,
} from '@/components/context/LocalizationContext'
import {
  PLUS_MESSAGES,
  normalizePlusLocale,
  usePlusI18n,
  type PlusLocale,
} from './plus-i18n'

const ALL_LOCALES: PlusLocale[] = ['ja', 'en', 'ko', 'zh-CN', 'zh-TW']

function makeWrapper(ctxValue: {
  selected?: string
  language?: string | { 'user-provided': string }
  hasData?: boolean
}) {
  const value = {
    data: {
      language: ctxValue.language ?? 'ja-JP',
      data: ctxValue.hasData === false ? {} : { dummyKey: 'dummyVal' },
    },
    plus: {
      selected: ctxValue.selected ?? 'auto',
      extra: {},
      select: () => {},
      setBase: () => {},
    },
    loadBundledLanguageFile: async () => {},
    loadLanguageFile: async () => {},
  } as unknown as LocalizationContextType

  return function Wrapper({ children }: { children: React.ReactNode }) {
    return React.createElement(LocalizationContext.Provider, { value }, children)
  }
}

describe('usePlusI18n locale resolution', () => {
  it.each([
    ['ja-JP', 'ja'],
    ['jaJp', 'ja'],
    ['en-US', 'en'],
    ['zh-CN', 'zh-CN'],
    [{ 'user-provided': 'ko-KR' }, 'ko'],
    [{ 'user-provided': 'zh-TW' }, 'zh-TW'],
  ] as const)(
    'resolves selected="auto" with language=%j -> %s',
    (language, expected) => {
      const { result } = renderHook(() => usePlusI18n(), {
        wrapper: makeWrapper({ selected: 'auto', language, hasData: true }),
      })
      expect(result.current.locale).toBe(expected)
    },
  )

  it('prefers explicit plus.selected over LocalizationContext data.language', () => {
    const { result } = renderHook(() => usePlusI18n(), {
      wrapper: makeWrapper({
        selected: 'en',
        language: 'ja-JP',
        hasData: true,
      }),
    })
    expect(result.current.locale).toBe('en')
  })

  it('falls back to ja when LocalizationContext has no provider data', () => {
    const { result } = renderHook(() => usePlusI18n(), {
      wrapper: makeWrapper({
        selected: 'auto',
        language: 'en-US',
        hasData: false,
      }),
    })
    expect(result.current.locale).toBe('ja')
  })

  it('normalizes known aliases consistently', () => {
    expect(normalizePlusLocale('ja-JP')).toBe('ja')
    expect(normalizePlusLocale('jaJp')).toBe('ja')
    expect(normalizePlusLocale('en-US')).toBe('en')
    expect(normalizePlusLocale('ko-KR')).toBe('ko')
    expect(normalizePlusLocale('zh-CN')).toBe('zh-CN')
    expect(normalizePlusLocale('zh-TW')).toBe('zh-TW')
  })
})

describe('PLUS_MESSAGES 5-locale parity', () => {
  it('has identical keys and non-empty values across all 5 locales', () => {
    const baseKeys = Object.keys(PLUS_MESSAGES.ja).sort()
    expect(baseKeys.length).toBeGreaterThan(0)

    for (const locale of ALL_LOCALES) {
      const dict = PLUS_MESSAGES[locale]
      expect(dict, `missing locale dict: ${locale}`).toBeDefined()

      const keys = Object.keys(dict).sort()
      const missing = baseKeys.filter((k) => !keys.includes(k))
      const extra = keys.filter((k) => !baseKeys.includes(k))

      expect(missing, `[${locale}] missing keys: ${missing.join(', ')}`).toEqual(
        [],
      )
      expect(extra, `[${locale}] extra keys: ${extra.join(', ')}`).toEqual([])

      for (const k of baseKeys) {
        const val = dict[k]
        expect(typeof val, `[${locale}].${k} must be string`).toBe('string')
        expect(
          val.trim().length,
          `[${locale}].${k} must not be empty`,
        ).toBeGreaterThan(0)
      }
    }
  })

  it('interpolates variables in pt()', () => {
    const { result } = renderHook(() => usePlusI18n(), {
      wrapper: makeWrapper({
        selected: 'auto',
        language: 'ja-JP',
        hasData: true,
      }),
    })
    const msg = result.current.pt('bridge.endpoint', { port: 18321 })
    expect(msg).toContain('18321')
    expect(msg).not.toContain('{port}')
  })
})
