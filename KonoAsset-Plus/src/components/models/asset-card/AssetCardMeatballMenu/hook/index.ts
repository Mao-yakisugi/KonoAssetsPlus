import { useLocalization } from '@/hooks/use-localization'
import { useToast } from '@/hooks/use-toast'
import { useAssetSummaryViewStore } from '@/stores/AssetSummaryViewStore'
import { useCallback, useContext } from 'react'
import { deleteAsset, openBoothUrl } from '../logic'
import { PreferenceContext } from '@/components/context/PreferenceContext'
import { useDataManagementDialogStore } from '@/stores/dialogs/DataManagementDialogStore'

type Props = {
  id: string
  boothItemID?: number
}

type ReturnProps = {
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

  const hasBoothItem =
    boothItemID !== undefined &&
    Number.isSafeInteger(boothItemID) &&
    boothItemID > 0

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
    if (!hasBoothItem) return
    const error = await openBoothUrl(boothItemID)
    if (error !== null) {
      toast({
        title: t('assetcard:more-button:open-booth'),
        description: error,
        variant: 'destructive',
      })
    }
  }, [hasBoothItem, boothItemID, toast, t])

  return {
    openBoothPage: hasBoothItem ? openBoothPage : undefined,
    executeAssetDeletion,
    openDataManagementDialog: () => openDataManagementDialog(id),
    useTrashBin: preference.useTrashBin,
  }
}
