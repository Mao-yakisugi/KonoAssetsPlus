import { useEffect, useSyncExternalStore } from 'react'
import type { LocalizationData } from '@/lib/bindings'

// Optional contract with public/konoasset-plus.js. No extension is required.
type PlusLanguages = {
  selected: string
  extra: Record<string, Record<string, string>>
  select: (language: string) => void
  setBase: (language: string) => void
}

declare global {
  interface Window {
    kapLanguages?: PlusLanguages
  }
}

const subscribe = (listener: () => void) => {
  window.addEventListener('kap-languages', listener)
  return () => window.removeEventListener('kap-languages', listener)
}
const snapshot = () => window.kapLanguages

export const usePlusLanguages = (base: LocalizationData) => {
  const plus = useSyncExternalStore(subscribe, snapshot, () => undefined)
  useEffect(() => {
    if (typeof base.language === 'string') plus?.setBase(base.language)
  }, [base.language, plus])
  return plus
}
