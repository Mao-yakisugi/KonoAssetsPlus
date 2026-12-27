/* global window, document, localStorage, Event */
import { expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { runInThisContext } from 'node:vm'

it('keeps the language offline, reconnects, and reverts rejected writes', async () => {
  vi.useFakeTimers()
  const key = 'konoassets_plus_settings_v1'
  localStorage.setItem(key, JSON.stringify({uiLang:'auto',onboardingDone:true}))
  document.body.innerHTML = '<div id="root"><button data-preference-tab="logs"></button></div>'
  let online = false
  let scans = 0
  const writes = []
  vi.stubGlobal('__KAP_BRIDGE_IPC__', {
    authorizedFetch: async (url, options = {}) => globalThis.fetch(url.startsWith('http') ? url : `http://127.0.0.1:18321${url}`, options),
    authorizeBridgeIframe: async () => true,
  })
  vi.stubGlobal('fetch', async (url,options={}) => {
    if (!online || url.startsWith('/')) return {ok:false,status:503}
    if (url.endsWith('/api/plugins')) scans++
    if (options.body) {
      const patch=JSON.parse(options.body)
      writes.push(patch)
      if ('booth_auto_mode' in patch) return {ok:false,status:403}
    }
    return {ok:true,json:async()=>({ok:true,token:'dummy',plugins:[],environment:'TEST',targetMatch:true})}
  })
  try {
    runInThisContext(readFileSync('public/konoasset-plus.js','utf8'))
    await vi.advanceTimersByTimeAsync(1000)
    expect(scans).toBe(0)
    const select=document.getElementById('kp-ui-lang')
    for(const theme of ['light','dark']) {
      document.documentElement.className=theme
      for(const lang of ['ja','en','ko','zh-CN','zh-TW','auto']) {
        select.value=lang
        select.dispatchEvent(new Event('change'))
        expect(window.kapLanguages.selected).toBe(lang)
        expect(document.getElementById('kp-settings-nav-btn').textContent.trim()).toBeTruthy()
      }
    }
    await vi.advanceTimersByTimeAsync(1000)
    online=true
    await vi.advanceTimersByTimeAsync(5000)
    expect(scans).toBe(1)
    expect(writes.some(p=>p.ui_lang_auto===true)).toBe(true)
    expect(JSON.parse(localStorage.getItem(key)).uiLang).toBe('auto')
    const toggle=document.getElementById('kp-tg-auto')
    toggle.click()
    await vi.advanceTimersByTimeAsync(100)
    expect(toggle.checked).toBe(false)

    document.getElementById('kp-settings-nav-btn').click()
    const launch = document.getElementById('kap-open-tut-btn')
    launch.focus()
    expect(document.activeElement).toBe(launch)
    launch.click()
    const next = document.getElementById('kap-tut-next')
    expect(document.activeElement).toBe(next)
    window.openKonoAssetsPlusTutorial()
    expect(document.querySelectorAll('#kap-tutorial-modal')).toHaveLength(1)
    const row = document.getElementById('kp-st-bridge').closest('.kp-setting-row')
    row.getClientRects = () => [{}]
    row.scrollIntoView = vi.fn()
    next.click()
    next.click()
    await vi.advanceTimersByTimeAsync(300)
    expect(row.scrollIntoView).not.toHaveBeenCalled()
    window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' }))
    await vi.advanceTimersByTimeAsync(300)
    expect(document.getElementById('kap-tutorial-modal')).toBeNull()
    expect(document.activeElement).toBe(launch)
  } finally {
    delete window.__KONOASSET_PLUS_LOADED__
    vi.clearAllTimers()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})

it('reports unsynced language once after retry fails and translates migration preview', async () => {
  vi.useFakeTimers()
  delete window.__KONOASSET_PLUS_LOADED__
  const key = 'konoassets_plus_settings_v1'
  localStorage.setItem(key, JSON.stringify({ uiLang: 'ja', onboardingDone: true }))
  document.body.innerHTML = '<div id="root"><button data-preference-tab="logs"></button></div>'
  let rejectLangWrites = 0
  let langWriteAttempts = 0
  vi.stubGlobal('__KAP_BRIDGE_IPC__', {
    authorizedFetch: async (url, options = {}) => globalThis.fetch(url.startsWith('http') ? url : `http://127.0.0.1:18321${url}`, options),
    authorizeBridgeIframe: async () => true,
  })
  vi.stubGlobal('fetch', async (url, options = {}) => {
    if (url.startsWith('/')) return { ok: false, status: 503 }
    if (url.endsWith('/api/migration/preview')) {
      return {
        ok: true,
        json: async () => ({
          ok: true,
          exportedAt: '2026-12-23T01:00:00Z',
          counts: {
            boxes: 2,
            assetBoxLinksMatched: 3,
            assetBoxLinksUnmatched: 1,
            sharedBoxItems: 4,
            outfits: 5,
            plugins: 6,
          },
          securityNote: 'safe-note',
        }),
      }
    }
    if (options.body) {
      const patch = JSON.parse(options.body)
      if ('ui_lang' in patch) {
        langWriteAttempts++
        if (rejectLangWrites > 0) {
          rejectLangWrites--
          return { ok: false, status: 500 }
        }
      }
    }
    return {
      ok: true,
      json: async () => ({
        ok: true,
        token: 'dummy',
        plugins: [],
        environment: 'TEST',
        targetMatch: true,
        konoasset_data_dir: 'D:\\dummy',
      }),
    }
  })
  try {
    runInThisContext(readFileSync('public/konoasset-plus.js', 'utf8'))
    await vi.advanceTimersByTimeAsync(1000)
    const select = document.getElementById('kp-ui-lang')
    const statusMsg = document.getElementById('kp-status-msg')

    // 初回失敗のみで再同期が成功すれば未同期表示を出さない
    langWriteAttempts = 0
    rejectLangWrites = 1
    select.value = 'en'
    select.dispatchEvent(new Event('change'))
    await vi.advanceTimersByTimeAsync(200)
    expect(langWriteAttempts).toBe(2)
    expect(statusMsg.dataset.kpLangUnsynced).toBeUndefined()

    // 再同期も失敗したときだけ既存の接続状態表示に未同期を一度だけ知らせる
    langWriteAttempts = 0
    rejectLangWrites = 2
    select.value = 'ko'
    select.dispatchEvent(new Event('change'))
    await vi.advanceTimersByTimeAsync(200)
    expect(langWriteAttempts).toBe(2)
    expect(statusMsg.dataset.kpLangUnsynced).toBe('1')
    expect(statusMsg.textContent).toContain('동기화하지 못했습니다')

    // 移行プレビューを表示し、言語切替で日本語が残らないことを確認する
    const fileInput = document.getElementById('kp-migration-file-input')
    Object.defineProperty(fileInput, 'files', {
      configurable: true,
      value: [{ text: async () => JSON.stringify({ version: 1 }) }],
    })
    fileInput.dispatchEvent(new Event('change'))
    await vi.advanceTimersByTimeAsync(200)

    const previewText = document.getElementById('kp-migration-preview-text')
    expect(previewText.textContent).toContain('복원 미리보기')
    expect(previewText.textContent).not.toContain('復元プレビュー')
    expect(previewText.textContent).not.toContain('書き出し日時')

    rejectLangWrites = 0
    for (const [lang, title, exported] of [
      ['en', 'Restore preview', 'Exported at'],
      ['zh-CN', '恢复预览', '导出时间'],
      ['zh-TW', '還原預覽', '匯出時間'],
      ['ja', '復元プレビュー', '書き出し日時'],
    ]) {
      select.value = lang
      select.dispatchEvent(new Event('change'))
      await vi.advanceTimersByTimeAsync(200)
      expect(previewText.textContent).toContain(title)
      expect(previewText.textContent).toContain(exported)
      if (lang !== 'ja') {
        expect(previewText.textContent).not.toContain('復元プレビュー')
        expect(previewText.textContent).not.toContain('書き出し日時')
      }
    }
    expect(statusMsg.dataset.kpLangUnsynced).toBeUndefined()
  } finally {
    delete window.__KONOASSET_PLUS_LOADED__
    vi.clearAllTimers()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})
