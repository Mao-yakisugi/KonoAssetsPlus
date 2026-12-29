import { FC } from 'react'
import { useAssetCardMeatballMenu } from './hook'
import { InternalAssetCardMeatballMenu } from './internal'

type Props = {
  id: string
  className?: string
  boothItemID?: number
  openEditAssetDialog: () => void
}

export const AssetCardMeatballMenu: FC<Props> = ({
  id,
  className,
  boothItemID,
  openEditAssetDialog,
}) => {
  const {
    openBoothPage,
    executeAssetDeletion,
    openDataManagementDialog,
    useTrashBin,
  } = useAssetCardMeatballMenu({
    id,
    boothItemID,
  })

  return (
    <InternalAssetCardMeatballMenu
      className={className}
      onOpenBooth={openBoothPage}
      openEditAssetDialog={openEditAssetDialog}
      openDataManagementDialog={openDataManagementDialog}
      executeAssetDeletion={executeAssetDeletion}
      useTrashBin={useTrashBin}
    />
  )
}
