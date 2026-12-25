import { useState, useEffect, useContext, useRef } from 'react'
import { onFileDrop } from './logic'
import { UpdateDialogContext } from '@/components/context/UpdateDialogContext'
import { PreferenceContext } from '@/components/context/PreferenceContext'
import { useDragDropStore } from '@/stores/DragDropStore'
import { DragDropHandler } from '@/stores/DragDropStore/index.types'

type ReturnProps = {
  isDragAndHover: boolean
  showingAssetCount: number
  setShowingAssetCount: (count: number) => void
  addAssetDialogOpen: boolean
  setAddAssetDialogOpen: (open: boolean) => void
  setEditAssetDialogAssetId: (assetId: string | null) => void
  setEditAssetDialogOpen: (open: boolean) => void
  editAssetDialogAssetId: string | null
  editAssetDialogOpen: boolean
}

export const useTopPage = (): ReturnProps => {
  const [addAssetDialogOpen, setAddAssetDialogOpen] = useState(false)

  const [editAssetDialogOpen, setEditAssetDialogOpen] = useState(false)
  const [editAssetDialogAssetId, setEditAssetDialogAssetId] = useState<
    string | null
  >(null)

  const [showingAssetCount, setShowingAssetCount] = useState(0)

  const [isDragAndHover, setDragAndHover] = useState(false)

  const { register } = useDragDropStore()
  const { checkForUpdate } = useContext(UpdateDialogContext)
  const { preference } = useContext(PreferenceContext)
  const checkedUpdateRef = useRef(false)

  useEffect(() => {
    const handler: DragDropHandler = {
      uniqueId: 'top-page',
      priority: 0,
      fn: async (event) => {
        onFileDrop(event, setDragAndHover)
        return false
      },
    }

    register(handler)
  }, [register])

  useEffect(() => {
    if (checkedUpdateRef.current) return
    if (preference.autoUpdate === false) return
    checkedUpdateRef.current = true
    checkForUpdate()
  }, [checkForUpdate, preference.autoUpdate])

  return {
    isDragAndHover,
    showingAssetCount,
    setShowingAssetCount,
    addAssetDialogOpen,
    setAddAssetDialogOpen,
    setEditAssetDialogAssetId,
    setEditAssetDialogOpen,
    editAssetDialogAssetId,
    editAssetDialogOpen,
  }
}
