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
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})
