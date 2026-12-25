/// <reference types="node" />
import { existsSync, readFileSync } from 'node:fs'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { LocalizationContextProvider } from '.'
import { LanguageSelector } from '@/components/model-legacy/preference/LanguageSelector'
import { useLocalizationContext } from './hook'
import { LocalizationContext } from '.'
import { useLocalization } from '@/hooks/use-localization'
import { LanguageSelectArea } from '@/pages/AnimatedSetup/components/LanguageSelectArea'
import en from '@/locales/en-US.json'
import enGb from '@/locales/en-GB.json'
import ja from '@/locales/ja-JP.json'
import zh from '@/locales/zh-CN.json'

const locales = ['ko-KR', 'zh-TW'].map((code) =>
  JSON.parse(readFileSync(`public/plus-locales/${code}.json`, 'utf8')),
)

afterEach(() => {
  cleanup()
  delete window.kapLanguages
})

it('matches every core translation key across src/locales and public/plus-locales', () => {
  const allowedEmptyKeys: Record<string, ReadonlySet<string>> = {
    'ja-JP': new Set(['mainnavbar:total-asset-count:foretext']),
  }
  for (const language of [enGb, ja, zh, ...locales]) {
    expect(Object.keys(language.data).sort()).toEqual(
      Object.keys(en.data).sort(),
    )
  }
  for (const language of [en, enGb, ja, zh, ...locales]) {
    const allowedEmpty = allowedEmptyKeys[language.language]
    for (const [key, value] of Object.entries(language.data)) {
      expect(value, `${language.language}.${key}`).toEqual(expect.any(String))
      if (allowedEmpty?.has(key) && value === '') continue
      expect(value).not.toMatch(/^\s*$|\?\?|�/)
    }
  }
})

it('matches every 5-language key in KonoAsset-Ext extension/locales when present', () => {
  const extJaPath = '../KonoAsset-Ext/extension/locales/ja.json'
  if (!existsSync(extJaPath)) return
  const extBase = JSON.parse(readFileSync(extJaPath, 'utf8')) as Record<string, string>
  const baseKeys = Object.keys(extBase).sort()
  expect(baseKeys.length).toBeGreaterThan(0)
  for (const code of ['en', 'ko', 'zh-CN', 'zh-TW']) {
    const dict = JSON.parse(
      readFileSync(`../KonoAsset-Ext/extension/locales/${code}.json`, 'utf8'),
    ) as Record<string, string>
    expect(Object.keys(dict).sort(), `extension locale mismatch: ${code}`).toEqual(
      baseKeys,
    )
    for (const [k, v] of Object.entries(dict)) {
      expect(typeof v, `${code}.${k}`).toBe('string')
      expect(v.trim().length, `${code}.${k}`).toBeGreaterThan(0)
    }
  }
})

const Probe = () => {
  const { t } = useLocalization()
  return (
    <div>
      {[
        'assetview:background:no-assets',
        'mainsidebar:text-search',
        'assetcard:more-button:data-management',
        'preference:settings',
      ].map((key) => (
        <span key={key}>{t(key)}</span>
      ))}
    </div>
  )
}

it('keeps extra settings choices out of native preferences', async () => {
  const select = vi.fn()
  const setLanguage = vi.fn()
  window.kapLanguages = {
    selected: 'ko',
    select,
    setBase: vi.fn(),
    extra: Object.fromEntries(locales.map((l) => [l.language, l.data])),
  }
  const Settings = () => {
    const context = useLocalizationContext()
    return (
      <LocalizationContext.Provider value={context}>
        <LanguageSelector
          language={context.data.language}
          setLanguage={setLanguage}
        />
      </LocalizationContext.Provider>
    )
  }
  const scroll = HTMLElement.prototype.scrollIntoView
  HTMLElement.prototype.scrollIntoView = vi.fn()
  try {
    render(<Settings />)
    const trigger = screen.getByRole('combobox', { name: '언어' })
    expect(trigger.textContent).toContain('한국어')
    fireEvent.keyDown(trigger, { key: 'ArrowDown' })
    const tw = await screen.findByRole('option', { name: '繁體中文' })
    fireEvent.keyDown(tw, { key: 'Enter' })
    expect(select).toHaveBeenCalledWith('zh-TW')
    expect(setLanguage).not.toHaveBeenCalled()
  } finally {
    HTMLElement.prototype.scrollIntoView = scroll
  }
})

it('switches setup and app translations and restores the native UI on removal', () => {
  const setBase = vi.fn()
  const select = (selected: string) => {
    window.kapLanguages = {
      selected,
      setBase,
      select,
      extra: Object.fromEntries(locales.map((l) => [l.language, l.data])),
    }
    window.dispatchEvent(new Event('kap-languages'))
  }
  render(
    <LocalizationContextProvider>
      <LanguageSelectArea />
      <Probe />
    </LocalizationContextProvider>,
  )
  const original = document.body.textContent
  expect(screen.queryByText('한국어')).toBeNull()
  act(() => select('auto'))
  fireEvent.click(screen.getByText('한국어'))
  for (const text of [
    '등록된 에셋이 없습니다',
    '텍스트 검색',
    '에셋 데이터 관리',
    '일반 설정',
  ]) {
    expect(screen.getByText(text)).toBeTruthy()
  }
  fireEvent.click(screen.getByText('繁體中文'))
  expect(screen.getByText('通用設定')).toBeTruthy()
  for (const [code, locale] of [
    ['ja', ja],
    ['en', en],
    ['zh-CN', zh],
  ] as const) {
    act(() => select(code))
    expect(screen.getByText(locale.data['preference:settings'])).toBeTruthy()
  }
  act(() => {
    delete window.kapLanguages
    window.dispatchEvent(new Event('kap-languages'))
  })
  expect(document.body.textContent).toBe(original)
})
