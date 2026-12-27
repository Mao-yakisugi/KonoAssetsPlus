import { PreferenceTabIDs } from '@/pages/Preference/hook'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Separator } from '@/components/ui/separator'
import { TabsContent } from '@/components/ui/tabs'
import { usePlusI18n } from '@/lib/plus-i18n'
import { AlertTriangle } from 'lucide-react'
import { FC } from 'react'

import { ImportSection } from './section/ImportSection'
import { ExportSection } from './section/ExportSection'

type Props = {
  id: PreferenceTabIDs
}

export const AdapterTab: FC<Props> = ({ id }) => {
  const { pt } = usePlusI18n()

  return (
    <TabsContent value={id} className="mt-0 w-full h-screen overflow-y-auto">
      <div className="p-8 w-full min-h-full space-y-8">
        <Alert className="border-amber-500/50 bg-amber-500/10 text-foreground">
          <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-400" />
          <AlertTitle className="font-semibold">
            {pt('adapter.scopeNoticeTitle')}
          </AlertTitle>
          <AlertDescription className="mt-1 text-xs leading-relaxed text-muted-foreground">
            {pt('adapter.scopeNoticeBody')}
          </AlertDescription>
        </Alert>
        <ImportSection />
        <Separator className="w-full" />
        <ExportSection />
      </div>
    </TabsContent>
  )
}
