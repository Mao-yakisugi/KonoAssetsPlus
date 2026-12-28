import { useLocalization } from '@/hooks/use-localization'
import { useToast } from '@/hooks/use-toast'
import { useAssetSummaryViewStore } from '@/stores/AssetSummaryViewStore'
import { useCallback, useContext, useEffect, useState } from 'react'
import { deleteAsset, fetchBoothUrl, openBoothUrl } from '../logic'
import { PreferenceContext } from '@/components/context/PreferenceContext'
import { useDataManagementDialogStore } from '@/stores/dialogs/DataManagementDialogStore'

type Props = {
  id: string
  boothItemID?: number
}

type ReturnProps = {
  boothUrl: string | null
  openBoothPage: (() => Promise<void>) | undefined
  executeAssetDeletion: () => Promise<void>
  openDataManagementDialog: () => void
  useTrashBin: boolean
}

export const useAssetCardMeatballMenu = ({
  id,
  boothItemID,
}: Props): ReturnProps => {
  const { t } = useLocalization()
  const { toast } = useToast()

  const [boothUrl, setBoothUrl] = useState<string | null>(null)

  const { preference } = useContext(PreferenceContext)

  const deleteAssetSummaryFromFrontend = useAssetSummaryViewStore(
    (state) => state.deleteAssetSummaryFromFrontend,
  )

  const { open: openDataManagementDialog } = useDataManagementDialogStore()

  const executeAssetDeletion = useCallback(async () => {
    await deleteAsset({
      id,
      deleteFromFrontend: deleteAssetSummaryFromFrontend,
      successToast: () =>
        toast({
          title: t('assetcard:more-button:success-delete-toast'),
        }),
      failedToast: (error: string) =>
        toast({
          title: t('assetcard:more-button:fail-delete-toast'),
          description: error,
        }),
    })
  }, [id, deleteAssetSummaryFromFrontend, toast, t])

  const openBoothPage = useCallback(async () => {
    if (boothItemID === undefined) return
    const error = await openBoothUrl(boothItemID)
    if (error !== null) {
      toast({
        title: t('assetcard:more-button:open-booth'),
        description: error,
        variant: 'destructive',
      })
    }
  }, [boothItemID, toast, t])

  useEffect(() => {
    if (boothItemID === undefined) {
      setBoothUrl(null)
      return
    }

    fetchBoothUrl(boothItemID).then(setBoothUrl)
  }, [boothItemID])

  return {
    boothUrl,
    openBoothPage: boothItemID !== undefined ? openBoothPage : undefined,
    executeAssetDeletion,
    openDataManagementDialog: () => openDataManagementDialog(id),
    useTrashBin: preference.useTrashBin,
  }
}
