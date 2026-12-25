import { FC, useCallback, useEffect, useRef, useState } from 'react'
import { useAssetSummaryViewStore } from '@/stores/AssetSummaryViewStore'
import { useAssetFilterStore } from '@/stores/AssetFilterStore'
import { isExtDisabled, useAssetBoxStore } from '@/stores/AssetBoxStore'
import { commands, ExternalMetadataChanges } from '@/lib/bindings'
import { InternalStatusBar } from './internal'

const EXTERNAL_CHANGE_POLL_MS = 4000

type Props = {
  filterAppliedAssetCount?: number
}

export const StatusBar: FC<Props> = ({ filterAppliedAssetCount }) => {
  const clearFilters = useAssetFilterStore((state) => state.clearFilters)
  const refreshFilteredIds = useAssetFilterStore(
    (state) => state.refreshFilteredIds,
  )
  const clearBoxSearchAndRelated = useAssetBoxStore(
    (s) => s.clearBoxSearchAndRelated,
  )
  const loadBoxes = useAssetBoxStore((s) => s.loadBoxes)
  const sortedAssetSummaries = useAssetSummaryViewStore(
    (state) => state.sortedAssetSummaries,
  )
  const refreshAssetSummaries = useAssetSummaryViewStore(
    (state) => state.refreshAssetSummaries,
  )

  const [externalChanges, setExternalChanges] =
    useState<ExternalMetadataChanges | null>(null)
  const [isReloading, setIsReloading] = useState(false)
  const [reloadError, setReloadError] = useState<string | null>(null)

  const checkingRef = useRef(false)
  const reloadingRef = useRef(false)

  const checkExternalChanges = useCallback(async () => {
    if (document.hidden || checkingRef.current || reloadingRef.current) {
      return
    }
    checkingRef.current = true
    try {
      const result = await commands.checkExternalMetadataChanges()
      if (result.status === 'ok') {
        setExternalChanges(result.data.hasChanges ? result.data : null)
      }
    } catch (error) {
      console.error('Failed to check external metadata changes:', error)
    } finally {
      checkingRef.current = false
    }
  }, [])

  useEffect(() => {
    void checkExternalChanges()

    const timer = window.setInterval(() => {
      void checkExternalChanges()
    }, EXTERNAL_CHANGE_POLL_MS)

    const onWindowFocus = () => {
      void checkExternalChanges()
    }
    const onVisibilityChange = () => {
      if (!document.hidden) {
        void checkExternalChanges()
      }
    }

    window.addEventListener('focus', onWindowFocus)
    document.addEventListener('visibilitychange', onVisibilityChange)

    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', onWindowFocus)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [checkExternalChanges])

  const handleReload = useCallback(async () => {
    if (reloadingRef.current) {
      return
    }
    reloadingRef.current = true
    setIsReloading(true)
    setReloadError(null)
    try {
      const result = await commands.reloadMetadataFromDisk()
      if (result.status === 'error') {
        setReloadError(result.error)
        return
      }

      await Promise.all([refreshAssetSummaries(), refreshFilteredIds()])
      if (!isExtDisabled()) {
        await loadBoxes(true).catch(() => {})
      }

      setExternalChanges(null)
      setReloadError(null)
    } catch (error) {
      setReloadError(error instanceof Error ? error.message : String(error))
    } finally {
      reloadingRef.current = false
      setIsReloading(false)
    }
  }, [loadBoxes, refreshAssetSummaries, refreshFilteredIds])

  const handleClearAll = useCallback(() => {
    clearFilters()
    clearBoxSearchAndRelated()
  }, [clearFilters, clearBoxSearchAndRelated])

  return (
    <InternalStatusBar
      totalAssetCount={sortedAssetSummaries.length}
      filterAppliedAssetCount={filterAppliedAssetCount}
      clearFilters={handleClearAll}
      externalChanges={externalChanges}
      isReloading={isReloading}
      reloadError={reloadError}
      onReload={handleReload}
    />
  )
}
