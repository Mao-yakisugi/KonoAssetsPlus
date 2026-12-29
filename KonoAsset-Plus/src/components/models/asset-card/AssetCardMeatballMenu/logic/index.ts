import { commands } from '@/lib/bindings'

type DeleteAssetProps = {
  id: string
  deleteFromFrontend: (id: string) => void
  successToast: () => void
  failedToast: (error: string) => void
}

export const deleteAsset = async ({
  id,
  deleteFromFrontend,
  successToast,
  failedToast,
}: DeleteAssetProps) => {
  const result = await commands.requestAssetDeletion(id)

  if (result.status === 'ok') {
    deleteFromFrontend(id)
    successToast()
  } else {
    failedToast(result.error)
  }
}

export const openBoothUrl = async (id: number): Promise<string | null> => {
  try {
    const result = await commands.openBoothUrl(id)
    return result.status === 'error' ? result.error : null
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}
